import {createContext, useCallback, useContext, useEffect, useRef, type ReactNode} from 'react'
import type {HubConnectInfo} from '../core/hub-auth'
import {useEditor} from '@portabletext/editor'
import {
  definePlugin,
  isDocumentSchemaType,
  useClient,
  useCurrentUser,
  type InputProps,
  type PortableTextPluginsProps,
  type SanityClient,
  type SchemaType,
} from 'sanity'
import {createPreviewSecret} from '@sanity/preview-url-secret/create-secret'

/**
 * Streams the open document's unsaved form value to the storefront's realtime preview hub, so
 * preview tabs update as the editor types instead of after the Studio's autosave (at most one save
 * per second while typing).
 *
 * The Studio is served on the storefront's origin (e.g. `/studio`), so requests go to the same
 * origin. Edits go over a WebSocket to the hub (`<endpoint>/socket`, opened when a document
 * opens), or as POSTs where one cannot open. Without a session, the plugin creates a Sanity
 * preview secret with the editor's own login and trades it for a signed cookie limited to the
 * live-edit routes (`<endpoint>/session`).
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
/** At most one send per document this often (a frame) while typing; the last value always goes. */
const THROTTLE_MS = 16
/** After a socket fails to open even with a fresh session, edits use POSTs for this long. */
const SOCKET_RETRY_MS = 30_000
/** Keeps the socket open through proxies that close quiet connections. */
const PING_MS = 20_000
/** A socket that has not opened by then is given up on (edits go as POSTs meanwhile). */
const SOCKET_OPEN_TIMEOUT_MS = 5_000
const SYSTEM_FIELDS = new Set(['_rev', '_updatedAt', '_createdAt', '_system'])
/**
 * A rich-text field's editor value stays over the form's this long after its last keystroke: the
 * form catches up within ~1 s, and after that the form is the authority (a collaborator's change,
 * an undo from history).
 */
const RICH_TEXT_HOLD_MS = 2_000

type PathSegment = string | number | {_key: string} | [number | '', number | '']
type RichTextOverride = {path: PathSegment[]; blocks: unknown; at: number}
type Doc = {_id: string; _type: string; [field: string]: unknown}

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

function createTransport(endpoint: string, studioPath: string, source: string) {
  let seq = 0
  let disabled = false
  let session: Promise<boolean> | null = null
  let socket: WebSocket | null = null
  let opening: Promise<WebSocket | null> | null = null
  let socketRetryAt = 0
  const senders = new Map<
    string,
    {pending: Doc | null; timer: ReturnType<typeof setTimeout> | null}
  >()

  function post(document: Doc): Promise<Response> {
    return fetch(endpoint, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({document, seq: ++seq}),
    })
  }

  /** Trade a fresh preview secret for the live-edit cookie. Shared by concurrent callers. */
  function startSession(client: SanityClient, userId: string | undefined): Promise<boolean> {
    session ??= (async () => {
      try {
        const {secret} = await createPreviewSecret(
          client,
          source,
          `${location.origin}${studioPath}`,
          userId,
        )
        const url = `${endpoint}/session?sanity-preview-secret=${encodeURIComponent(secret)}`
        // A JSON body keeps SvelteKit's CSRF check (which refuses form-like POSTs) out of the way.
        const response = await fetch(url, {
          method: 'POST',
          credentials: 'same-origin',
          headers: {'content-type': 'application/json'},
          body: '{}',
        })
        return response.ok
      } catch {
        return false
      } finally {
        // Let a later 401 (an expired cookie) start a new session.
        setTimeout(() => (session = null), 5_000)
      }
    })()
    return session
  }

  /**
   * How to reach the hub: `try` the same-origin socket and ask only if it fails to open, or what
   * asking found (`same-origin` for a service binding, `direct` for a remote hub, whose URL
   * carries a short-lived live-edit token and so is asked for on every open).
   */
  let route: 'try' | 'same-origin' | 'direct' = 'try'

  /** The hub's direct socket URL, or `null` (no live-edit session, or not a remote hub). */
  async function directUrl(): Promise<URL | null> {
    try {
      const response = await fetch(`${endpoint}/socket`, {
        credentials: 'same-origin',
        headers: {accept: 'application/json'},
      })
      // 401: no session yet; ask again once one starts.
      if (response.status === 401) return null
      if (response.ok && (response.headers.get('content-type') ?? '').includes('json')) {
        route = 'direct'
        return new URL(((await response.json()) as HubConnectInfo).socket)
      }
      route = 'same-origin'
    } catch {
      // Unknown: stay on the same-origin socket.
    }
    return null
  }

  function connect(url: URL): Promise<WebSocket | null> {
    return new Promise((resolve) => {
      const ws = new WebSocket(url)
      let ping: ReturnType<typeof setInterval> | undefined
      // An upgrade nothing answers (Vite dev) neither opens nor closes: give up on it.
      const timeout = setTimeout(() => ws.close(), SOCKET_OPEN_TIMEOUT_MS)
      ws.addEventListener('open', () => {
        clearTimeout(timeout)
        ping = setInterval(() => ws.send('ping'), PING_MS)
        resolve(ws)
      })
      ws.addEventListener('close', () => {
        clearTimeout(timeout)
        clearInterval(ping)
        if (socket === ws) socket = null
        resolve(null)
      })
    })
  }

  /** Open the edit socket; `null` if it closes first (no session cookie, or no hub). */
  async function openSocket(): Promise<WebSocket | null> {
    if (route === 'direct') {
      const url = await directUrl()
      return url ? connect(url) : null
    }
    const url = new URL(`${endpoint}/socket`, location.href)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    const ws = await connect(url)
    if (ws || route === 'same-origin') return ws
    // The same-origin socket didn't open: the hub may be remote.
    const direct = await directUrl()
    return direct ? connect(direct) : null
  }

  /** The edit socket, opened on first use and reopened after it drops. */
  function editSocket(client: SanityClient, userId: string | undefined): Promise<WebSocket | null> {
    if (socket?.readyState === WebSocket.OPEN) return Promise.resolve(socket)
    if (Date.now() < socketRetryAt) return Promise.resolve(null)
    opening ??= (async () => {
      let ws = await openSocket()
      // A refused upgrade (no session cookie yet) only shows as a close: start one and retry.
      if (!ws && (await startSession(client, userId))) ws = await openSocket()
      if (!ws) socketRetryAt = Date.now() + SOCKET_RETRY_MS
      socket = ws
      return ws
    })().finally(() => (opening = null))
    return opening
  }

  async function send(document: Doc, client: SanityClient, userId: string | undefined) {
    // Never wait for the socket: use it when it is open, otherwise POST this edit and let the
    // socket open (or reopen) in the background for the next one.
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({document, seq: ++seq}))
      return
    }
    void editSocket(client, userId)
    try {
      let response = await post(document)
      if (response.status === 401 && (await startSession(client, userId))) {
        response = await post(document)
      }
      // No route (a Studio not served by the storefront) or no hub: stop trying.
      if (response.status === 404 || response.status === 503) disabled = true
    } catch {
      // Offline or the storefront is down; the saved draft still reaches the hub.
    }
  }

  function queue(document: Doc, client: SanityClient, userId: string | undefined) {
    if (disabled) return
    let sender = senders.get(document._id)
    if (!sender) senders.set(document._id, (sender = {pending: null, timer: null}))
    sender.pending = document
    if (sender.timer) return
    const flush = () => {
      const next = sender.pending
      sender.pending = null
      if (!next) {
        sender.timer = null
        return
      }
      void send(next, client, userId)
      sender.timer = setTimeout(flush, THROTTLE_MS)
    }
    flush()
  }

  return {editSocket, queue}
}

type Transport = ReturnType<typeof createTransport>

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
    const last = useRef<string | null>(null)
    const latest = useRef(value)
    latest.current = value
    const richText = useRef(new Map<string, RichTextOverride>())

    // Open the edit socket with the document, so the first keystroke does not wait for it.
    const id = value?._id
    useEffect(() => {
      if (id) void transport.editSocket(client, user?.id)
    }, [id, client, user?.id])

    const broadcast = useCallback(
      (base: Doc | undefined) => {
        if (!base?._id || !base._id.startsWith('drafts.')) return
        let doc = base
        const now = Date.now()
        for (const [key, override] of richText.current) {
          if (now - override.at > RICH_TEXT_HOLD_MS) richText.current.delete(key)
          else doc = setAtPath(doc, override.path, override.blocks) as Doc
        }
        // Ignore autosaves: they change only `_rev`/`_updatedAt`, not what the page shows.
        const json = JSON.stringify(doc, (key, field: unknown) =>
          SYSTEM_FIELDS.has(key) ? undefined : field,
        )
        // The first value is what the editor opened; only edits after that are sent.
        if (last.current === null) {
          last.current = json
          return
        }
        if (json === last.current) return
        last.current = json
        transport.queue(doc, client, user?.id)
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
  const transport = createTransport(endpoint, studioPath, source)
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
