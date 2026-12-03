/**
 * The Studio layer: for signed-in editors only, a `StudioProvider` with the project's own Studio
 * config, so the bar can use Studio state and components. `sanity` and the config load lazily
 * (they're the embedded Studio's own chunks, usually cached already). The provider gets an
 * in-memory router, so it never touches the bar's URL.
 *
 * - Search: the Studio's own `SearchPopover` (previews, filters, recent searches), pre-filtered to
 *   the types that have pages; picking a result reports `{_id, _type}` up instead of opening it.
 * - Sharing: the editor's Studio client, for the share menu's sharing switch.
 * - New documents (the Visual Editor tool): the "Create new document" popover.
 *
 * The document pane is the Visual Editor tool's alone (`../studio`); the site bar has none.
 *
 * The provider's router follows the bar's perspective through its sticky `perspective` and
 * `excludedPerspectives` params (what the Studio's own URL carries).
 */
import {LayerProvider} from '@sanity/ui'
import {createPortal} from 'react-dom'
import {
  type ComponentType,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react'
import type {PaneSide} from '../core/protocol'
import {NewDocumentMenu, type NewDocumentOption, type NewDocumentSanity} from './NewDocumentMenu'

/** Loads the project's Studio config (`defineConfig(...)`), e.g. from `sanity.config.ts`. */
export type StudioConfigLoader = () => Promise<unknown>

export type StudioSearchItem = {_id: string; _type: string}

export type StudioSearch = {
  open: boolean
  /** Document types with pages; the popover opens filtered to these. */
  types: string[]
  onClose: () => void
  onSelect: (item: StudioSearchItem) => void
}

type SchemaType = {name: string; title?: string}

type SanityModule = {
  StudioProvider: ComponentType<{
    config: unknown
    basePath?: string
    unstable_history?: unknown
    unstable_noAuthBoundary?: boolean
    children: ReactNode
  }>
  SearchProvider: ComponentType<{children?: ReactNode}>
  SearchPopover: ComponentType<{
    open: boolean
    onClose: () => void
    onItemSelect: (item: StudioSearchItem) => void
    disableIntentLink?: boolean
  }>
  useSearchState: () => {
    state: {terms: {types?: SchemaType[]}}
    dispatch: (action: {type: 'TERMS_TYPE_ADD'; schemaType: SchemaType}) => void
  }
  useSchema: () => {get: (name: string) => SchemaType | undefined}
  useClient: (options: {apiVersion: string}) => unknown
  useCurrentUser: () => {id: string} | null
}

type MemoryHistory = {
  location: {pathname: string; search: string}
  replace: (path: string) => void
  listen: (listener: (update: {location: {search: string}}) => void) => () => void
}

/** The perspective sticky params the bar controls. */
const PERSPECTIVE_PARAMS = ['perspective', 'excludedPerspectives']

/** `history` is null in native mode, where the Studio's own router is in charge. */
type Loaded = {sanity: SanityModule; config: unknown; history: MemoryHistory | null}

/** Drag (or arrow-key) resizing from a pane's inner edge. */
export type PaneResize = {start: () => void; to: (width: number) => void; end: () => void}

/** Studio's pane resizer: an invisible strip on the pane's edge that shows a line while in use. */
export function PaneResizer({
  width,
  side,
  resize,
}: {
  width: number
  side: PaneSide
  resize: PaneResize
}) {
  // Moving the pointer away from the pane's own edge widens it.
  const direction = side === 'right' ? -1 : 1
  const drag = useRef<{x: number; width: number} | null>(null)
  const [active, setActive] = useState(false)

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = {x: event.clientX, width}
    setActive(true)
    resize.start()
  }
  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!drag.current) return
    // A release outside the window can go unreported: no button held means the drag is over.
    if (event.buttons === 0) return onPointerUp()
    resize.to(drag.current.width + direction * (event.clientX - drag.current.x))
  }
  function onPointerUp() {
    if (!drag.current) return
    drag.current = null
    setActive(false)
    resize.end()
  }
  const endRef = useRef(onPointerUp)
  endRef.current = onPointerUp
  useEffect(() => {
    if (!active) return
    const end = () => endRef.current()
    window.addEventListener('blur', end)
    return () => window.removeEventListener('blur', end)
  }, [active])
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 64 : 16
    if (event.key === 'ArrowLeft') resize.to(width - direction * step)
    else if (event.key === 'ArrowRight') resize.to(width + direction * step)
    else return
    event.preventDefault()
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize editor"
      aria-valuenow={width}
      tabIndex={0}
      className="preview-bar-pane-resizer"
      data-side={side}
      data-active={active ? '' : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onLostPointerCapture={onPointerUp}
      onKeyDown={onKeyDown}
      onKeyUp={(event) => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') resize.end()
      }}
    />
  )
}

/** Reports the editor's Studio client and user ID (the share menu's sharing switch). */
function SharingClientBridge({
  sanity,
  onClient,
}: {
  sanity: SanityModule
  onClient: (studio: {client: unknown; userId?: string} | null) => void
}) {
  const client = sanity.useClient({apiVersion: '2025-02-19'})
  const userId = sanity.useCurrentUser()?.id
  useEffect(() => {
    onClient({client, userId})
    return () => onClient(null)
  }, [client, userId, onClient])
  return null
}

/** Sets the Studio search's type filter to the page types once, the first time it opens. */
function TypeFilterPreset({sanity, types}: {sanity: SanityModule; types: string[]}) {
  const {state, dispatch} = sanity.useSearchState()
  const schema = sanity.useSchema()
  const done = useRef(false)
  useEffect(() => {
    if (done.current) return
    done.current = true
    const current = new Set((state.terms.types ?? []).map((type) => type.name))
    for (const name of types) {
      const schemaType = schema.get(name)
      if (schemaType && !current.has(name)) dispatch({type: 'TERMS_TYPE_ADD', schemaType})
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return null
}

/**
 * The search popover's own layer. `SearchPopover` closes on Escape and outside clicks only while
 * it is the top layer (no layers above it), and draws its backdrop and card in the layer's
 * z-index; without its own, it shares the Studio's root layer with the document pane's layers, so
 * it never closes while the pane is open and sits under the pane. In the Visual Editor
 * (`portal`), it also covers the whole tool, as the navbar's search covers the Studio: its
 * backdrop and card are absolutely positioned, so they're placed against a viewport-sized box on
 * the body instead of the bar's column.
 */
function SearchLayer({portal, children}: {portal: boolean; children: ReactNode}) {
  const layer = <LayerProvider zOffset={SEARCH_Z_OFFSET}>{children}</LayerProvider>
  if (!portal) return layer
  return createPortal(
    <div
      className="preview-bar-search-layer"
      style={{position: 'absolute', inset: 0, pointerEvents: 'none'}}
    >
      {layer}
    </div>,
    document.body,
  )
}

/** Above the document pane's layers (its headers, menus and dialogs sit well below 1000). */
const SEARCH_Z_OFFSET = 1000

export function StudioLayer({
  load,
  studioPath,
  perspective,
  onSharingClient,
  newDocument,
  search,
  native,
  onReady,
  onError,
}: {
  load?: StudioConfigLoader
  studioPath: string
  /** The bar's perspective as Studio URL params (`perspective`, `excludedPerspectives`). */
  perspective?: string
  /** The "Create new document" popover, anchored to the bar's "+" button. */
  newDocument?: {
    open: boolean
    anchor: HTMLElement | null
    onClose: () => void
    onSelect: (option: NewDocumentOption) => void
  }
  /** Receives the editor's Studio client and user ID, for toggling Presentation's sharing. */
  onSharingClient?: (studio: {client: unknown; userId?: string} | null) => void
  search?: StudioSearch
  /**
   * Rendered inside a running Studio (the Visual Editor tool): its `sanity` module. No config is
   * loaded and no `StudioProvider` mounted; the Studio's own context, router and perspective apply.
   */
  native?: unknown
  onReady?: () => void
  onError?: (error: unknown) => void
}) {
  const [loaded, setLoaded] = useState<Loaded | null>(() =>
    native ? {sanity: native as SanityModule, config: null, history: null} : null,
  )
  const location = perspective ? `${studioPath}?${perspective}` : studioPath
  const locationRef = useRef(location)
  locationRef.current = location

  useEffect(() => {
    if (native) {
      onReady?.()
      return
    }
    if (!load) return
    let cancelled = false
    Promise.all([import('sanity'), import('history'), load()])
      .then(([sanity, {createMemoryHistory}, config]) => {
        if (cancelled) return
        setLoaded({
          sanity: sanity as unknown as SanityModule,
          config,
          history: createMemoryHistory({initialEntries: [locationRef.current]}),
        })
        onReady?.()
      })
      .catch((error) => {
        console.error('sanity-visual-editor: could not load the Studio layer', error)
        onError?.(error)
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, studioPath])

  // A perspective switch in the bar moves the Studio router's sticky params with it. Only the params
  // change: the router redirects the bare base path to a tool, and while it resolves a path it has
  // no state, so `WorkspaceRouterProvider` would swap its children for a loading screen.
  useEffect(() => {
    if (!loaded?.history) return
    const {pathname, search} = loaded.history.location
    const params = new URLSearchParams(search)
    for (const name of PERSPECTIVE_PARAMS) params.delete(name)
    for (const [name, value] of new URLSearchParams(perspective ?? '')) params.set(name, value)
    const query = params.toString()
    const next = query ? `${pathname}?${query}` : pathname
    if (next !== `${pathname}${search}`) loaded.history.replace(next)
  }, [loaded, perspective])

  if (!loaded) return null
  const {sanity} = loaded
  const {StudioProvider, SearchProvider, SearchPopover} = sanity
  const content = (
    <>
      {onSharingClient && <SharingClientBridge sanity={sanity} onClient={onSharingClient} />}
      {newDocument?.open && (
        <NewDocumentMenu
          sanity={sanity as unknown as NewDocumentSanity}
          studioPath={studioPath}
          {...newDocument}
        />
      )}
      {search && (
        <SearchLayer portal={Boolean(native)}>
          <SearchProvider>
            {search.open && <TypeFilterPreset sanity={sanity} types={search.types} />}
            <SearchPopover
              open={search.open}
              onClose={search.onClose}
              onItemSelect={search.onSelect}
              disableIntentLink
            />
          </SearchProvider>
        </SearchLayer>
      )}
    </>
  )
  if (!loaded.history) return content
  return (
    <StudioProvider
      config={loaded.config}
      basePath={studioPath}
      unstable_history={loaded.history}
      unstable_noAuthBoundary
    >
      {content}
    </StudioProvider>
  )
}
