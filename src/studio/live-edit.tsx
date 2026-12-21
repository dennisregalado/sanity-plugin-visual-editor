import {createContext, useCallback, useContext, useEffect, useRef, type ReactNode} from 'react'
import {useEditor} from '@portabletext/editor'
import {
  definePlugin,
  isDocumentSchemaType,
  useClient,
  useCurrentUser,
  type InputProps,
  type PortableTextPluginsProps,
  type SchemaType,
} from 'sanity'
import {trackEdit, type Baseline} from './live-edit-changes'
import {
  createLiveEditTransport,
  type LiveEditDocument,
  type LiveEditTransport,
} from './live-edit-transport'

/**
 * Streams the open document's unsaved form value to the storefront's realtime preview hub, so
 * preview tabs update as the editor types instead of after the Studio's autosave (at most one save
 * per second while typing).
 *
 * The Studio is served on the storefront's origin (e.g. `/studio`), so requests go to the same
 * origin. Edits go over a WebSocket to the hub (`<endpoint>/socket`, opened when a document
 * opens), or as POSTs where one cannot open (`createLiveEditTransport`). Without a session, the
 * plugin creates a Sanity preview secret with the editor's own login and trades it for a signed
 * cookie limited to the live-edit routes (`<endpoint>/session`).
 *
 * Rich text: the Portable Text editor hands its changes to the form in batches (250 ms after
 * typing pauses, every second while it continues), but emits each keystroke at once as a `patch`
 * event. A Portable Text plugin (inside every rich-text editor) reports the editor's value on each
 * patch, with the field's path from its input, and the document is sent with that value in place.
 */

export type LiveEditOptions = {
  /** Storefront live-edit base endpoint. Default `/api/preview/live-edit`. */
  endpoint?: string
  /** Studio base path used when creating the preview secret. Default `/studio`. */
  studioPath?: string
  /** Source label passed to `createPreviewSecret`. Default `'visual-editor-live-edit'`. */
  source?: string
}

const DEFAULT_ENDPOINT = '/api/preview/live-edit'
const DEFAULT_STUDIO_PATH = '/studio'
const DEFAULT_SOURCE = 'visual-editor-live-edit'
const API_VERSION = '2025-02-19'
/**
 * A rich-text field's editor value stays over the form's this long after its last keystroke: the
 * form catches up within ~1 s, and after that the form is the authority (a collaborator's change,
 * an undo from history).
 */
const RICH_TEXT_HOLD_MS = 2_000

type PathSegment = string | number | {_key: string} | [number | '', number | '']
type RichTextOverride = {path: PathSegment[]; blocks: unknown; at: number}
type Doc = LiveEditDocument

/** Lets a rich-text field hand its editor's current value to the document's broadcaster. */
const RichTextContext = createContext<((path: PathSegment[], blocks: unknown) => void) | null>(null)
/** The rich-text field's path, for the Portable Text plugin rendered inside its editor. */
const RichTextPathContext = createContext<PathSegment[] | null>(null)

/** `value` with `replacement` at `path` (object keys, array indexes, `{ _key }` array items). */
function setAtPath(value: unknown, path: PathSegment[], replacement: unknown): unknown {
  if (!path.length) return replacement
  const [head, ...rest] = path
  if (Array.isArray(value)) {
    const index =
      typeof head === 'number'
        ? head
        : typeof head === 'object' && head && '_key' in head
          ? value.findIndex((item) => (item as {_key?: string} | null)?._key === head._key)
          : -1
    if (index < 0 || index >= value.length) return value
    const copy = [...value]
    copy[index] = setAtPath(copy[index], rest, replacement)
    return copy
  }
  if (typeof head !== 'string') return value
  const object = (value ?? {}) as Record<string, unknown>
  return {...object, [head]: setAtPath(object[head], rest, replacement)}
}

/** A Portable Text field: an array whose members include a `block` type. */
function isRichText(schemaType: SchemaType): boolean {
  if (schemaType.jsonType !== 'array') return false
  return schemaType.of.some((member) => {
    for (let type: SchemaType | undefined = member; type; type = type.type) {
      if (type.name === 'block') return true
    }
    return false
  })
}

type Transport = LiveEditTransport

/** Inside each rich-text editor: reports the editor's value on every patch. */
function LiveRichTextPlugins(props: PortableTextPluginsProps) {
  return (
    <>
      {props.renderDefault(props)}
      <RichTextPatches />
    </>
  )
}

function RichTextPatches(): ReactNode {
  const editor = useEditor()
  const report = useContext(RichTextContext)
  const path = useContext(RichTextPathContext)
  useEffect(() => {
    if (!report || !path) return
    // One call per settled burst of patches (a keystroke, a paste), with the editor's new value.
    const subscription = editor.on(
      'patch',
      () => report(path, editor.getSnapshot().context.value),
      {
        batch: true,
      },
    )
    return () => subscription.unsubscribe()
  }, [editor, report, path])
  return null
}

function createLiveDocumentInput(transport: Transport) {
  return function LiveDocumentInput(props: InputProps) {
    const value = props.value as Doc | undefined
    const client = useClient({apiVersion: API_VERSION})
    const user = useCurrentUser()
    const last = useRef<Baseline | null>(null)
    const latest = useRef(value)
    latest.current = value
    const richText = useRef(new Map<string, RichTextOverride>())

    // Keeps the edit socket while the form is open (and shown: a hidden tool's effects stop).
    useEffect(() => transport.retain(), [])

    // Open the edit socket with the document, so the first keystroke does not wait for it.
    const id = value?._id
    useEffect(() => {
      if (id) void transport.editSocket(client, user?.id)
    }, [id, client, user?.id])

    const broadcast = useCallback(
      (base: Doc | undefined) => {
        if (!base?._id) return
        let doc = base
        const now = Date.now()
        for (const [key, override] of richText.current) {
          if (now - override.at > RICH_TEXT_HOLD_MS) richText.current.delete(key)
          else doc = setAtPath(doc, override.path, override.blocks) as Doc
        }
        const edit = trackEdit(last.current, doc)
        last.current = edit.last
        if (edit.send) transport.queue(doc, client, user?.id)
      },
      [client, user?.id],
    )

    useEffect(() => broadcast(value), [value, broadcast])

    const reportRichText = useCallback(
      (path: PathSegment[], blocks: unknown) => {
        if (blocks === undefined) return
        richText.current.set(JSON.stringify(path), {path, blocks, at: Date.now()})
        broadcast(latest.current)
      },
      [broadcast],
    )

    return (
      <RichTextContext.Provider value={reportRichText}>
        {props.renderDefault(props)}
      </RichTextContext.Provider>
    )
  }
}

/** Streams unsaved edits of the open document to the realtime preview hub. */
export const liveEditPlugin = definePlugin<LiveEditOptions | void>((options) => {
  const endpoint = (options?.endpoint ?? DEFAULT_ENDPOINT).replace(/\/+$/, '')
  const studioPath = options?.studioPath ?? DEFAULT_STUDIO_PATH
  const source = options?.source ?? DEFAULT_SOURCE
  const transport = createLiveEditTransport(endpoint, studioPath, source)
  const LiveDocumentInput = createLiveDocumentInput(transport)

  function LiveEditInput(props: InputProps) {
    if (isDocumentSchemaType(props.schemaType)) return <LiveDocumentInput {...props} />
    if (isRichText(props.schemaType)) {
      return (
        <RichTextPathContext.Provider value={props.path as PathSegment[]}>
          {props.renderDefault(props)}
        </RichTextPathContext.Provider>
      )
    }
    return props.renderDefault(props)
  }

  return {
    name: 'sanity-plugin-visual-editor/live-edit',
    form: {components: {input: LiveEditInput, portableText: {plugins: LiveRichTextPlugins}}},
  }
})
