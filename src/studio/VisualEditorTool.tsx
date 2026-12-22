/**
 * The Visual Editor tool: Presentation's layout with the preview bar. The bar runs along the top,
 * rendered natively in the Studio (`PreviewBarView`, with the Studio's own context), the site
 * (framed under `PREVIEW_BAR_FRAME_NAME`, at desktop width or as a 375px phone) fills the middle,
 * and the Studio's own document pane sits on the right.
 *
 * The tool is the bar's host, through the same `sanity-visual-editor:*` messages the site's host
 * uses (in process, no frame), and talks to the framed site's `mountPreviewBarFrame`: paths,
 * refreshes after a perspective switch, navigation from search. The site is framed on its origin,
 * which must be this Studio's origin (an embedded Studio). The bar's data comes from the Studio
 * (`useStudioBarData`), so it renders with the tool; the site is only asked to store the
 * perspective cookie, mint share links and resolve search results.
 *
 * The tool's own layout uses the Studio's CSS variables and plain elements.
 */
import {createPreviewSecret} from '@sanity/preview-url-secret/create-secret'
import {
  urlSearchParamPreviewPathname,
  urlSearchParamPreviewSecret,
} from '@sanity/preview-url-secret/constants'
import {Button, Card, Flex, Stack, Text} from '@sanity/ui'
import {
  type CSSProperties,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  type ObjectSchemaType,
  type Tool,
  useClient,
  useCurrentUser,
  useDocumentPreviewStore,
  useDocumentStore,
  usePerspective,
  useSchema,
  useTools,
  useWorkspace,
} from 'sanity'
import {
  DocumentPane,
  StructureToolProvider,
} from 'sanity/_dangerously_use_private_internals_that_do_not_follow_semver/structure'
import {
  MountedToolsContext,
  PaneRouterContext,
  PresentationDocumentContext,
  WorkspaceContext,
} from 'sanity/_singletons'
import {useRouter} from 'sanity/router'
import {PaneLayout} from 'sanity/structure'
import {
  DocumentPanel,
  type PanelEntry,
  type ReplaceRequest,
  type StructureModule,
} from '../bar/DocumentPanel'
import {useBarLanguages} from '../bar/LanguageMenu'
import {type BarHost, PreviewBarView} from '../bar/PreviewBar'
import {studioModule} from '../bar/studio-module'
import type {MoreMenuOptions} from '../bar/shell'
import {paneWorkspaceFor} from './pane-workspace'
import {previewParamToFollow} from './preview-param'
import {studioHomePath} from './studio-home'
import {useStudioBarData} from './studio-bar-data'
import type {LiveEditOptions} from './live-edit'
import {firstDocumentLocation, type VisualEditorLocations} from './locations'
import {VisualEditorNavigateContext} from './navigate'
import {previewPath, replacePaneEntry} from './replace-current'
import {PaneResizer} from '../bar/StudioLayer'
import {applyEdit, PANEL_WIDTH, panelLayout, readNumber, store} from '../bar/pane-state'
import {clientDocumentFetcher, createNodeDescriber, type LabelSchema} from '../core/node-labels'
import {findPageDocumentRule, type PageDocumentRule} from '../core/page-documents'
import {sameOriginPath} from '../core/paths'
import {
  isPreviewBarMessage,
  DEFAULT_VISUAL_EDITOR_TOOL,
  PREVIEW_BAR_FRAME_NAME,
  PREVIEW_BAR_HEIGHT,
  PREVIEW_BAR_ROUTE,
  type PreviewBarMessage,
  type PreviewBarSelection,
  type PreviewBarViewport,
} from '../core/protocol'

export type VisualEditorToolOptions = {
  /** The tool's name, in its URL. Default `visual-editor`. */
  name?: string
  /** Default `Visual Editor`. */
  title?: string
  previewUrl?: {
    /** The page opened without `?preview=`. Default `/`. */
    initial?: string
    /**
     * The site's preview-mode route, as in Presentation's `previewUrl.previewMode.enable`. The tool
     * creates a preview secret and opens the page through it. Default `/preview/enable`.
     */
    previewMode?: {enable: string}
  }
  /** The bar's route on the site. Default `/__visual-editor`. */
  barPath?: string
  /**
   * Presentation's document resolvers, with its API (`defineDocuments`, `defineLocations`):
   * - `mainDocuments`: which document each page shows; the pane opens it as you browse. Resolved
   *   with the editor's client; without it, the site's `/__visual-editor/document` route is asked.
   * - `locations`: where each document appears; every document form shows "Used on N pages", each
   *   page opening here.
   */
  resolve?: {
    mainDocuments?: PageDocumentRule[]
    locations?: VisualEditorLocations
  }
  /** @deprecated Use `resolve.mainDocuments`. */
  mainDocuments?: PageDocumentRule[]
  /** The site serves short preview links (`links` in `createPreviewBar`). Default `true`. */
  links?: boolean
  /** Document types the bar's Studio search opens filtered to. Default: all types. */
  searchTypes?: string[]
  /** The document pane's width. Default 420. */
  paneWidth?: number
  /**
   * Hide the Studio's navbar while the tool is open, so the preview bar is the only toolbar (its
   * logo goes back to the Studio). Default `true`.
   */
  hideStudioNavbar?: boolean
  /**
   * Stream unsaved edits (and Portable Text keystrokes) to the storefront's realtime preview hub.
   * Enabled by default (`true`); pass `false` to disable, or an options object to customize.
   */
  liveEdit?: boolean | LiveEditOptions
  /** The bar's "…" menu: a code link (e.g. the repository) and a document for site preferences. */
  menu?: MoreMenuOptions
}

/** Device widths: Presentation's narrow viewport, and a portrait tablet. */
const VIEWPORT_WIDTHS = {tablet: 768, mobile: 375} as const

const structure = {
  DocumentPane,
  PaneLayout,
  PaneRouterContext,
  StructureToolProvider,
} as unknown as StructureModule

/** Presentation's locations banner is redundant beside the page; see the bar's `NO_LOCATIONS`. */
const NO_LOCATIONS = {options: [{}], register: () => () => {}}

function sameSelection(a: PreviewBarSelection, b: PreviewBarSelection) {
  return (
    a.selected === b.selected && [...a.excluded].sort().join() === [...b.excluded].sort().join()
  )
}

function publishedId(id: string) {
  return id.replace(/^drafts\./, '').replace(/^versions\.[^.]+\./, '')
}

type Observable<T> = {
  subscribe: (observer: {next: (value: T) => void; error: (error: unknown) => void}) => {
    unsubscribe: () => void
  }
}

/** An observable's first value (rxjs's `firstValueFrom`, without depending on rxjs). */
function firstValue<T>(source: Observable<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    let done = false
    const subscription = source.subscribe({
      next(value) {
        if (done) return
        done = true
        resolve(value)
        queueMicrotask(() => subscription.unsubscribe())
      },
      error: reject,
    })
    if (done) subscription.unsubscribe()
  })
}

// The pulse moves between the Studio's two (opaque) skeleton colours rather than fading the bone:
// the page skeleton covers the loading site, which must never show through it, so the page
// appears at once when it's removed.
const SKELETON_CSS = `
@keyframes preview-bar-skeleton {
  from { background-color: var(--card-skeleton-color-from, #eeeef1); }
  to { background-color: var(--card-skeleton-color-to, #f7f7f8); }
}
.preview-bar-skeleton { background-color: var(--card-skeleton-color-from, #eeeef1); border-radius: 3px; animation: preview-bar-skeleton 0.9s ease-in-out infinite alternate; }
`

function Bone({
  width,
  height,
  style,
}: {
  width: number | string
  height: number | string
  style?: CSSProperties
}) {
  return <div className="preview-bar-skeleton" style={{width, height, flex: 'none', ...style}} />
}

/** The page area until the framed site reports its first page: one bone over the whole page. */
function PageSkeleton() {
  return (
    <div
      aria-busy="true"
      aria-label="Loading the page"
      className="preview-bar-skeleton"
      style={{position: 'absolute', inset: 0, borderRadius: 0}}
    >
      <style>{SKELETON_CSS}</style>
    </div>
  )
}

/**
 * How long the tool waits, after the frame's `load`, for the page's `mountPreviewBarFrame` to
 * report its path before it stops showing the skeleton and says the page didn't connect.
 */
export const FRAME_CONNECT_TIMEOUT_MS = 8000

/**
 * The page area when the site can't be shown: preview mode couldn't be enabled (`message`), or
 * the page loaded but never connected (Presentation's "Unable to connect").
 */
function PageError({
  message,
  enablePath,
  pageUrl,
  onRetry,
}: {
  message: string | null
  enablePath: string
  pageUrl: string | null
  onRetry: () => void
}) {
  return (
    <Flex
      align="center"
      justify="center"
      padding={4}
      style={{position: 'absolute', inset: 0, overflow: 'auto'}}
    >
      <Card role="alert" padding={4} radius={3} shadow={1} style={{maxWidth: 440, width: '100%'}}>
        <Stack gap={4}>
          <Text size={2} weight="semibold">
            {message ? 'Couldn’t open the preview' : 'Unable to connect to the page'}
          </Text>
          {message ? (
            <Text size={1} muted>
              {message}
            </Text>
          ) : (
            <Stack gap={3}>
              <Text size={1} muted>
                The page loaded but didn’t connect to the Visual Editor. Check that:
              </Text>
              <ul style={{margin: 0, paddingLeft: 20, display: 'grid', gap: 12}}>
                <li>
                  <Text size={1} muted>
                    <code>previewMode.enable</code> (<code>{enablePath}</code>) is your site’s
                    preview-mode route, and its secret check passes
                  </Text>
                </li>
                <li>
                  <Text size={1} muted>
                    the page loads without an error
                  </Text>
                </li>
                <li>
                  <Text size={1} muted>
                    your layout calls <code>mountPreviewBarFrame</code> when{' '}
                    <code>isPreviewBarFrame()</code> is true
                  </Text>
                </li>
              </ul>
            </Stack>
          )}
          <Flex gap={2}>
            <Button mode="default" tone="primary" text="Retry" onClick={onRetry} />
            {pageUrl && (
              <Button
                as="a"
                mode="ghost"
                text="Open in new tab"
                href={pageUrl}
                target="_blank"
                rel="noopener"
              />
            )}
          </Flex>
        </Stack>
      </Card>
    </Flex>
  )
}

/**
 * The pane column until the page's document is known, laid out as the Studio's document pane is
 * (measured at 420px): the 50px header with the Published and Draft chips and its icon buttons,
 * the title's breadcrumb, the type label and the title, and the footer's status, Publish and
 * actions. No fields: they differ per type.
 */
function PaneSkeleton() {
  const round = {borderRadius: 999}
  // An icon button's glyph, centred in its 25px slot.
  const icon = (right: number) => (
    <Bone width={17} height={17} style={{position: 'absolute', top: 16, right, ...round}} />
  )
  return (
    <div
      aria-busy="true"
      aria-label="Loading the document"
      style={{position: 'relative', height: '100%'}}
    >
      <style>{SKELETON_CSS}</style>
      <div
        style={{
          position: 'relative',
          height: 50,
          borderBottom: '1px solid var(--card-border-color)',
        }}
      >
        <div style={{position: 'absolute', top: 12, left: 12, display: 'flex', gap: 4}}>
          <Bone width={98} height={25} style={round} />
          <Bone width={68} height={25} style={round} />
        </div>
        {icon(16)}
        {icon(45)}
        {icon(74)}
        {icon(103)}
      </div>
      <div style={{position: 'absolute', left: 20, right: 20, top: 69}}>
        <Bone width={96} height={12} />
      </div>
      <div style={{position: 'absolute', left: 20, right: 20, top: 131}}>
        <Bone width={36} height={12} />
      </div>
      <div style={{position: 'absolute', left: 20, right: 20, top: 159}}>
        <Bone width="45%" height={21} />
      </div>
      <div
        style={{
          position: 'absolute',
          left: 16,
          right: 16,
          bottom: 12,
          height: 25,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
        }}
      >
        <Bone width={21} height={21} style={round} />
        <Bone width={68} height={12} />
        <div style={{flex: 1}} />
        <Bone width={79} height={25} />
        <Bone width={17} height={17} style={{...round, margin: '0 4px'}} />
      </div>
    </div>
  )
}

/** The tool pane's width, apart from the site pane's (the tool's pane is full height). */
const PANE_WIDTH_KEY = 'sanity-visual-editor:visual-editor-pane-width'

/**
 * Below this tool width the page and the document no longer sit side by side: one shows at a time
 * under the bar, as in Presentation, and the bar's Edit toggles between them. It leaves the page
 * about 480px beside a 420px pane, so neither is squeezed (the pane's header clips under 400px).
 */
export const NARROW_TOOL_WIDTH = 900

type NarrowView = 'preview' | 'document'

/** An element's width, kept current: the tool lays out by its own space, not the window's. */
function useElementWidth(ref: RefObject<HTMLElement | null>) {
  const [width, setWidth] = useState(() => window.innerWidth)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    setWidth(element.getBoundingClientRect().width)
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
  return width
}

export function VisualEditorTool({tool}: {tool: Tool<VisualEditorToolOptions>}) {
  const options = tool.options ?? {}
  const barPath = options.barPath ?? PREVIEW_BAR_ROUTE
  const enablePath = options.previewUrl?.previewMode?.enable ?? '/preview/enable'
  // The pane resizes from its inner edge, as the site's pane does: live while dragging, clamped so
  // the page keeps its minimum width, remembered on release. Sized by the tool's own width.
  const rootRef = useRef<HTMLDivElement | null>(null)
  const toolWidth = useElementWidth(rootRef)
  const narrow = toolWidth < NARROW_TOOL_WIDTH
  const [narrowView, setNarrowView] = useState<NarrowView>('preview')
  const [preferredPaneWidth, setPreferredPaneWidth] = useState(
    () => readNumber(PANE_WIDTH_KEY) ?? options.paneWidth ?? PANEL_WIDTH,
  )
  const paneWidth = panelLayout(preferredPaneWidth, toolWidth).width
  const [resizing, setResizing] = useState(false)
  const paneWidthRef = useRef(paneWidth)
  paneWidthRef.current = paneWidth
  const paneResize = useMemo(
    () => ({
      start: () => setResizing(true),
      to: (width: number) => setPreferredPaneWidth(width),
      end: () => {
        setResizing(false)
        setPreferredPaneWidth(paneWidthRef.current)
        store('localStorage', PANE_WIDTH_KEY, String(paneWidthRef.current))
      },
    }),
    [],
  )
  const origin = window.location.origin

  const router = useRouter()
  const workspace = useWorkspace()
  const {basePath} = workspace
  const basePathRef = useRef(basePath)
  basePathRef.current = basePath
  const routerRef = useRef(router)
  routerRef.current = router
  // Exit goes back to the default tool as the editor left it, when the Studio kept it mounted.
  const tools = useTools()
  const {inactiveToolStates} = useContext(MountedToolsContext)
  const homePathRef = useRef<() => string | null>(() => null)
  homePathRef.current = () =>
    studioHomePath(tools, basePath, tool.name, inactiveToolStates, window.location.search)
  const previewParam = new URLSearchParams(
    (router.state._searchParams as [string, string][] | undefined) ?? [],
  ).get('preview')
  /** The last `?preview=` the tool wrote or followed: any other value came from outside. */
  const syncedPreviewParam = useRef(previewParam)
  const initialPath = useMemo(() => {
    // Same-origin paths only: the page is framed under the tool's bar and goes to the site's
    // enable route as its redirect.
    return sameOriginPath(previewParam) ?? options.previewUrl?.initial ?? '/'
    // Only the first page: the frame navigates itself after that.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The bar's data, from the Studio: it renders with the tool.
  const studioBarData = useStudioBarData({
    barPath,
    visualEditorTool: tool.name || DEFAULT_VISUAL_EDITOR_TOOL,
    links: options.links ?? true,
    searchTypes: options.searchTypes,
  })
  // The site's languages, asked here rather than by the bar: with them, the bar's market picker
  // takes the place of the document header's language filter (`paneWorkspace`).
  const barLanguages = useBarLanguages(studioBarData.basePath, undefined)
  const barData = useMemo(
    () => ({...studioBarData, languages: barLanguages}),
    [studioBarData, barLanguages],
  )
  // Without the document header's language filter while the bar has the market picker
  const paneWorkspace = useMemo(
    () => paneWorkspaceFor(workspace, barLanguages),
    [workspace, barLanguages],
  )

  // Perspective, both ways: the bar's switches move the Studio's sticky params; the Studio's own
  // switches (the pane's chips, the navbar menu) go to the bar, which stores them and refreshes.
  const {selectedPerspectiveName, excludedPerspectives, perspectiveStack} = usePerspective()
  const studioSelection = useMemo<PreviewBarSelection>(
    () => ({selected: selectedPerspectiveName ?? 'drafts', excluded: excludedPerspectives ?? []}),
    [selectedPerspectiveName, excludedPerspectives],
  )
  const studioSelectionRef = useRef(studioSelection)
  studioSelectionRef.current = studioSelection

  /** Stores a perspective in the site's cookie; `false` outside preview mode (the route 404s). */
  const storePerspective = useCallback(
    async (selection: PreviewBarSelection) => {
      const response = await fetch(`${barPath}/perspective`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {'content-type': 'application/json'},
        body: JSON.stringify(selection),
      })
      return response.ok
    },
    [barPath],
  )

  // Start: store the Studio's perspective for the site. That also tells whether the editor is in
  // preview mode already (the route answers only then): if so, the site loads directly; otherwise
  // preview mode is enabled as Presentation does it, through a preview secret, and the perspective
  // is stored once the site is in.
  const client = useClient({apiVersion: '2025-02-19'})
  const currentUser = useCurrentUser()
  const [frameSrc, setFrameSrc] = useState<string | null>(null)
  const [frameError, setFrameError] = useState<string | null>(null)
  // Bumped by Retry: starts over (enabling preview mode again) with a new frame.
  const [attempt, setAttempt] = useState(0)
  const perspectiveStored = useRef(false)
  // With `reactActivityMode` the Studio keeps the tool mounted while the editor is in another tool,
  // and runs its effects again when it shows: the frame, kept too, stays on the page it was on.
  const frameSrcRef = useRef(frameSrc)
  frameSrcRef.current = frameSrc
  useEffect(() => {
    if (frameSrcRef.current) return
    let cancelled = false
    async function start() {
      const stored = await storePerspective(studioSelectionRef.current).catch(() => false)
      if (cancelled) return
      if (stored) {
        perspectiveStored.current = true
        setFrameSrc(new URL(initialPath, origin).toString())
        return
      }
      const {secret} = await createPreviewSecret(
        client,
        'sanity-plugin-visual-editor/visual-editor',
        window.location.href,
        currentUser?.id,
      )
      if (cancelled) return
      const url = new URL(enablePath, origin)
      url.searchParams.set(urlSearchParamPreviewSecret, secret)
      url.searchParams.set(urlSearchParamPreviewPathname, initialPath)
      setFrameSrc(url.toString())
    }
    start().catch((error: unknown) => {
      console.error('sanity-visual-editor: could not enable preview mode', error)
      if (!cancelled)
        setFrameError('Couldn’t open the preview. Check that you can edit this dataset.')
    })
    return () => {
      cancelled = true
    }
    // Once per tool mount, and again on Retry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt])

  const siteFrame = useRef<HTMLIFrameElement | null>(null)
  const [viewport, setViewport] = useState<PreviewBarViewport>('desktop')
  const device = viewport === 'desktop' ? null : VIEWPORT_WIDTHS[viewport]
  const [path, setPath] = useState<string | null>(null)
  const [mainDocument, setMainDocument] = useState<{id: string; type: string} | null>(null)
  const [mainDocumentLoaded, setMainDocumentLoaded] = useState(false)
  // The pane: open with the page's document by default; closing it is remembered until Edit.
  const [stack, setStack] = useState<PanelEntry[]>([])
  const [paneWanted, setPaneWanted] = useState(true)
  /** `replaceCurrent`'s entry for the page's document, once the preview reaches its page. */
  const pendingPageEntry = useRef<PanelEntry | null>(null)

  // The bar's host, in process: its messages go to `handleBarMessage`, the tool's to its listeners.
  const barListeners = useRef(new Set<(message: PreviewBarMessage) => void>())
  const postToBar = useCallback((message: PreviewBarMessage) => {
    for (const listener of barListeners.current) listener(message)
  }, [])
  const handleBarMessage = useRef<(message: PreviewBarMessage) => void>(() => {})
  const pathRef = useRef<string | null>(null)
  const barHost = useMemo<BarHost>(
    () => ({
      post: (message) => handleBarMessage.current(message),
      subscribe(listener) {
        barListeners.current.add(listener)
        return () => barListeners.current.delete(listener)
      },
      initialPath: () => pathRef.current,
    }),
    [],
  )

  const postToSite = useCallback(
    (message: PreviewBarMessage) => siteFrame.current?.contentWindow?.postMessage(message, origin),
    [origin],
  )

  // Hidden behind another tool (`reactActivityMode`), the framed page keeps running: tell it, so it
  // lets its live connection go after a while, and takes it up again once shown. The frame is read
  // here, not at cleanup: a hidden tool's refs are detached by then.
  useEffect(() => {
    const frame = siteFrame.current
    if (!frame) return
    const tell = (visible: boolean) =>
      frame.contentWindow?.postMessage(
        {type: 'sanity-visual-editor:visibility', visible} satisfies PreviewBarMessage,
        origin,
      )
    tell(true)
    return () => tell(false)
  }, [frameSrc, attempt, origin])

  // Click-to-edit's labels and drift check for the framed page: the Studio's schema, and documents
  // in the Studio's perspective.
  const schema = useSchema()
  const describerKey = JSON.stringify(perspectiveStack)
  const describer = useMemo(
    () =>
      createNodeDescriber(
        schema as unknown as LabelSchema,
        clientDocumentFetcher(
          client as unknown as Parameters<typeof clientDocumentFetcher>[0],
          perspectiveStack,
        ),
      ),
    // `perspectiveStack` by value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [schema, client, describerKey],
  )
  const describerRef = useRef(describer)
  describerRef.current = describer
  const reportFocus = useCallback(
    (focus: {id: string; path: string} | null) =>
      postToSite({
        type: 'sanity-visual-editor:focus',
        id: focus?.id ?? '',
        path: focus?.path ?? '',
      }),
    [postToSite],
  )

  // Enabled through a secret: store the perspective once the site is in, then refresh it.
  const pathKnown = path !== null
  useEffect(() => {
    if (!pathKnown || perspectiveStored.current) return
    perspectiveStored.current = true
    storePerspective(studioSelectionRef.current)
      .then((stored) => {
        if (stored) postToSite({type: 'sanity-visual-editor:refresh'})
      })
      .catch(() => {})
  }, [pathKnown, storePerspective, postToSite])

  // The page's main document: Presentation's `mainDocuments` rules resolved here with the editor's
  // client in the Studio's perspective, or the site's route without them.
  const mainDocuments = options.resolve?.mainDocuments ?? options.mainDocuments
  const stackKey = JSON.stringify(perspectiveStack)
  // The first page is known before the site loads (`?preview=`), so the pane starts with it.
  const documentPath = path ?? initialPath
  useEffect(() => {
    let cancelled = false
    let lookup: Promise<{_id: string; _type: string} | null>
    if (mainDocuments) {
      const rule = findPageDocumentRule(mainDocuments, documentPath, origin)
      lookup = rule
        ? client
            .withConfig({perspective: perspectiveStack as never})
            .fetch<{_id: string; _type: string} | null>(
              `*[${rule.filter}][0]{_id, _type}`,
              rule.params,
              {tag: 'preview-bar.main-document'},
            )
        : Promise.resolve(null)
    } else {
      lookup = fetch(`${barPath}/document?${new URLSearchParams({path: documentPath})}`, {
        credentials: 'same-origin',
      })
        .then((response) => (response.ok ? response.json() : {document: null}))
        .then(({document}: {document: {_id: string; _type: string} | null}) => document)
    }
    lookup
      .then((document) => {
        if (!cancelled)
          setMainDocument(document ? {id: publishedId(document._id), type: document._type} : null)
      })
      .catch(() => {
        if (!cancelled) setMainDocument(null)
      })
      .finally(() => {
        if (!cancelled) setMainDocumentLoaded(true)
      })
    return () => {
      cancelled = true
    }
    // `perspectiveStack` by value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentPath, barPath, mainDocuments, client, stackKey])

  // The pane follows the page while it's wanted.
  // A page reached through `replaceCurrent` opens its document with the params asked for.
  useEffect(() => {
    if (!paneWanted) return
    const pending = pendingPageEntry.current
    pendingPageEntry.current = null
    setStack((current) => {
      if (!mainDocument) return []
      if (pending?.id === mainDocument.id) return [{...pending, type: mainDocument.type}]
      return current[0]?.id === mainDocument.id
        ? current
        : [{id: mainDocument.id, type: mainDocument.type, params: {}}]
    })
  }, [mainDocument, paneWanted])

  // The page's document for the bar's page picker, which previews it with the Studio's own
  // `Preview` (the type's icon or media, the live title).
  useEffect(() => {
    if (mainDocumentLoaded)
      postToBar({type: 'sanity-visual-editor:page-document', document: mainDocument})
  }, [mainDocument, mainDocumentLoaded, postToBar])

  const paneOpen = stack.length > 0
  // The pane's column shows while its document loads too, so the bar lays out for it from the start.
  const paneLoading = paneWanted && !mainDocumentLoaded
  const columnOpen = paneOpen || paneLoading
  const editorAvailable = mainDocument !== null
  // Narrow, the document shows only while there's one to show; otherwise the page does.
  const view: NarrowView = narrowView === 'document' && columnOpen ? 'document' : 'preview'
  // The bar's Edit hides while the pane is beside the page. Narrow, it's a toggle: pressed while
  // the document shows instead of the page.
  const barEditorOpen = narrow ? view === 'document' : columnOpen
  useEffect(() => {
    postToBar({
      type: 'sanity-visual-editor:editor-state',
      open: barEditorOpen,
      available: editorAvailable,
      toggle: narrow,
    })
  }, [barEditorOpen, editorAvailable, narrow, postToBar])

  const changeStack = useCallback((next: PanelEntry[]) => {
    if (next.length === 0) {
      setPaneWanted(false)
      setNarrowView('preview')
    }
    setStack(next)
  }, [])

  const lastBarSelection = useRef<PreviewBarSelection | null>(null)
  useEffect(() => {
    const fromBar = lastBarSelection.current
    if (!fromBar || sameSelection(fromBar, studioSelection)) return
    postToBar({type: 'sanity-visual-editor:set-perspective', selection: studioSelection})
  }, [studioSelection, postToBar])

  const menu = options.menu
  const barOptions = useMemo(
    () => ({
      menu: {
        code: menu?.code,
        editPreferences: menu?.preferences
          ? () => routerRef.current.navigateIntent('edit', menu.preferences!)
          : undefined,
      },
    }),
    [menu],
  )

  const onIntent = useCallback((name: string, params: Record<string, string>) => {
    if (name === 'edit' && params.id && params.type) {
      setStack((current) => [...current, {id: params.id!, type: params.type!, params: {}}])
      return
    }
    routerRef.current.navigateIntent(name, params)
  }, [])

  /** The Studio's `?preview=` follows the page, as Presentation's does. */
  const syncPreviewParam = useCallback((pagePath: string) => {
    const {state, navigate} = routerRef.current
    const params = ((state._searchParams as [string, string][] | undefined) ?? []).filter(
      ([key]) => key !== 'preview',
    )
    syncedPreviewParam.current = pagePath
    navigate({...state, _searchParams: [...params, ['preview', pagePath]]} as never, {
      replace: true,
    })
  }, [])

  /**
   * Moves the preview to a page from outside it (`useVisualEditorNavigate`, `replaceCurrent`): the
   * framed site navigates with its own router (the message the bar's search sends), and reports the
   * page back as it does for any navigation. Before the site connects, it goes there once it does.
   */
  const pendingNavigation = useRef<string | null>(null)
  const navigatePreview = useCallback(
    (target: string) => {
      const next = sameOriginPath(target)
      if (!next) {
        console.warn(`sanity-visual-editor: can't preview "${target}": not a path on the site`)
        return
      }
      syncPreviewParam(next)
      if (pathRef.current === null) {
        pendingNavigation.current = next
        return
      }
      if (next !== pathRef.current) postToSite({type: 'sanity-visual-editor:navigate', href: next})
    },
    [syncPreviewParam, postToSite],
  )

  // A `?preview=` from outside moves the preview: a document's location link opens the tool the
  // Studio kept mounted (`reactActivityMode`), which read the param only when it first mounted.
  // Also runs when the kept tool shows again, after the link changed its state while hidden.
  useEffect(() => {
    if (previewParam === null || previewParam === syncedPreviewParam.current) return
    const next = previewParamToFollow(previewParam, syncedPreviewParam.current, pathRef.current)
    syncedPreviewParam.current = previewParam
    if (next) navigatePreview(next)
  }, [previewParam, navigatePreview])

  // `replaceCurrent` from the pane: the page's document moves the preview to the new document's
  // page (the pane follows); anything else is swapped in place.
  const documentStore = useDocumentStore()
  const previewStore = useDocumentPreviewStore()
  const locationResolvers = options.resolve?.locations
  const perspectiveStackRef = useRef(perspectiveStack)
  perspectiveStackRef.current = perspectiveStack
  const replaceEntry = useCallback(
    (index: number, request: ReplaceRequest) => {
      void replacePaneEntry(index, request, {
        getState: () => ({
          stack: latest.current.stack,
          mainDocumentId: latest.current.mainDocument?.id ?? null,
          path: latest.current.path,
        }),
        resolveType: (id) => firstValue(documentStore.resolveTypeForDocument(id)),
        resolveLocation: async (id, type) => {
          const schemaType = schema.get(type)
          if (!locationResolvers || !schemaType) return null
          const location = await firstDocumentLocation({
            id,
            version: undefined,
            schemaType: schemaType as ObjectSchemaType,
            resolvers: locationResolvers,
            documentStore,
            previewStore,
            perspectiveStack: perspectiveStackRef.current,
          })
          return location ? previewPath(location.href, origin) : null
        },
        navigatePreview: (pagePath, entry) => {
          pendingPageEntry.current = entry
          navigatePreview(pagePath)
        },
        setStack,
      }).catch((error: unknown) =>
        console.warn('sanity-visual-editor: replaceCurrent failed', error),
      )
    },
    [documentStore, previewStore, schema, locationResolvers, origin, navigatePreview],
  )

  // Messages from the bar (in process) and the framed site (`postMessage`).
  /** The bar's inspector, resent to the framed page after each load. */
  const inspectorRef = useRef(false)
  const latest = useRef({
    path,
    barEditorOpen,
    studioSelection,
    mainDocument,
    mainDocumentLoaded,
    stack,
  })
  latest.current = {path, barEditorOpen, studioSelection, mainDocument, mainDocumentLoaded, stack}
  pathRef.current = path
  const narrowRef = useRef(narrow)
  narrowRef.current = narrow
  /**
   * Edit: the page's document. Narrow, a pane already open (perhaps on another document) is behind
   * the page, so it's shown as it is.
   */
  const openEditor = useCallback(() => {
    const {mainDocument: main, stack: current} = latest.current
    if (current.length && narrowRef.current) {
      setNarrowView('document')
      return
    }
    if (!main) return
    setPaneWanted(true)
    setStack([{id: main.id, type: main.type, params: {}}])
    setNarrowView('document')
  }, [])
  handleBarMessage.current = (message) => {
    switch (message.type) {
      case 'sanity-visual-editor:ready':
        // After the bar's other listeners subscribe (the same commit's effects run first).
        queueMicrotask(() => {
          const {
            path: current,
            barEditorOpen: open,
            mainDocument: main,
            mainDocumentLoaded: loaded,
          } = latest.current
          if (current) postToBar({type: 'sanity-visual-editor:path', path: current})
          postToBar({
            type: 'sanity-visual-editor:editor-state',
            open,
            available: main !== null,
            toggle: narrowRef.current,
          })
          if (loaded) postToBar({type: 'sanity-visual-editor:page-document', document: main})
        })
        break
      case 'sanity-visual-editor:refresh':
        postToSite({type: 'sanity-visual-editor:refresh'})
        break
      case 'sanity-visual-editor:navigate':
        postToSite({type: 'sanity-visual-editor:navigate', href: message.href})
        break
      case 'sanity-visual-editor:viewport':
        setViewport(message.mode)
        break
      case 'sanity-visual-editor:open-document': {
        const {id, type, template, templateParameters} = message.document
        const entry: PanelEntry = {id, type, params: {}, template, templateParameters}
        setPaneWanted(true)
        setNarrowView('document')
        // The page's document replaces the stack; anything else (a new document, a search result
        // without a page) goes on top, so × goes back.
        setStack((current) =>
          !template && id === latest.current.mainDocument?.id
            ? [entry]
            : current.length
              ? [...current, entry]
              : [entry],
        )
        break
      }
      case 'sanity-visual-editor:perspective': {
        lastBarSelection.current = message.selection
        if (sameSelection(message.selection, latest.current.studioSelection)) break
        const {selected, excluded} = message.selection
        routerRef.current.navigate({
          stickyParams: {
            perspective: selected === 'drafts' ? null : selected,
            excludedPerspectives: excluded.length ? excluded.join(',') : null,
          },
        } as never)
        break
      }
      case 'sanity-visual-editor:open-editor':
        openEditor()
        break
      case 'sanity-visual-editor:close-editor':
        // Narrow: back to the page. The pane stays as it is behind it, for the next Edit.
        setNarrowView('preview')
        break
      case 'sanity-visual-editor:inspector':
        inspectorRef.current = message.active
        postToSite(message)
        break
      case 'sanity-visual-editor:studio-home': {
        // The default tool through the Studio's router, no reload: as the editor left it when the
        // Studio kept it mounted (`studioHomeState`), otherwise the workspace's root.
        routerRef.current.navigateUrl({path: homePathRef.current() ?? (basePathRef.current || '/')})
        break
      }
      case 'sanity-visual-editor:studio-link':
        routerRef.current.navigateUrl({path: `${basePathRef.current}${message.path}`})
        break
      // `menu` (overlays need no unclipping here) and `hide` don't apply in the tool.
    }
  }
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (event.origin !== origin || event.source !== siteFrame.current?.contentWindow) return
      if (!isPreviewBarMessage(event.data)) return
      const message = event.data
      switch (message.type) {
        case 'sanity-visual-editor:frame-path': {
          setPath(message.path)
          setConnectFailed(false)
          // A new page in the frame starts with click-to-edit off.
          postToSite({type: 'sanity-visual-editor:inspector', active: inspectorRef.current})
          postToBar({type: 'sanity-visual-editor:path', path: message.path})
          // A page asked for before the site connected.
          const pending = pendingNavigation.current
          pendingNavigation.current = null
          if (pending && pending !== message.path) {
            postToSite({type: 'sanity-visual-editor:navigate', href: pending})
            break
          }
          // The Studio's URL follows the page, as Presentation's `?preview=` does.
          syncPreviewParam(message.path)
          break
        }
        case 'sanity-visual-editor:refreshed':
          postToBar({type: 'sanity-visual-editor:refreshed'})
          break
        // Click-to-edit in the page: the page's document opens (or focuses) at the path, any
        // other document goes on the pane's stack.
        case 'sanity-visual-editor:edit': {
          const {stack: current, mainDocument: main} = latest.current
          setPaneWanted(true)
          setNarrowView('document')
          // From a closed pane, another document still opens above the page's (the pane follows
          // the page, and × goes back to it).
          const base =
            current.length || !main ? current : [{id: main.id, type: main.type, params: {}}]
          applyEdit(base, message, main?.id ?? null, setStack)
          break
        }
        case 'sanity-visual-editor:toggle-inspector':
          postToBar(message)
          break
        case 'sanity-visual-editor:describe':
          describerRef
            .current(message.nodes)
            .then((labels) => postToSite({type: 'sanity-visual-editor:labels', labels}))
            .catch((error: unknown) =>
              console.warn('sanity-visual-editor: could not describe the page', error),
            )
          break
        case 'sanity-visual-editor:live-status':
          postToBar(message)
          break
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [origin, postToBar, postToSite, syncPreviewParam])

  // Everything shows as soon as it's ready: the bar at once (Studio data), the page and the pane
  // each behind a skeleton until theirs arrives. The pane's column is held from the start, so the
  // page doesn't shift when the document opens.
  // The frame's `load` without a `frame-path` (a wrong enable route, a failed secret check, an
  // error page, a layout without `mountPreviewBarFrame`) would leave the skeleton up for good: after
  // a while, it gives way to an error card.
  const [frameLoads, setFrameLoads] = useState(0)
  const [connectFailed, setConnectFailed] = useState(false)
  useEffect(() => {
    if (frameLoads === 0 || path !== null) return
    const timer = setTimeout(() => setConnectFailed(true), FRAME_CONNECT_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [frameLoads, path])
  const retry = useCallback(() => {
    setConnectFailed(false)
    setFrameError(null)
    setFrameLoads(0)
    setPath(null)
    setFrameSrc(null)
    perspectiveStored.current = false
    setAttempt((value) => value + 1)
  }, [])
  const pageLoading = path === null && !frameError && !connectFailed

  // Like the bar on the site: the document pane runs top to bottom on the right, and the bar sits
  // beside it, above the page. Narrow, the pane takes the page's place under the bar instead, one
  // at a time. Both stay mounted (the hidden one keeps its size, out of sight), so the bar's Edit
  // toggles between them without reloading the page or losing the form's place.
  const documentShown = narrow && view === 'document'
  const layout = (
    <div
      ref={rootRef}
      style={{
        position: 'relative',
        display: 'flex',
        height: '100%',
        minHeight: 0,
        background: 'var(--card-bg-color)',
      }}
    >
      <div style={{display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, minHeight: 0}}>
        <div style={{position: 'relative', flex: 'none', height: PREVIEW_BAR_HEIGHT}}>
          <PreviewBarView
            data={barData}
            host={barHost}
            sanity={studioModule}
            options={barOptions}
            editorState={{open: barEditorOpen, available: editorAvailable, toggle: narrow}}
            pageDocument={mainDocumentLoaded ? mainDocument : undefined}
          />
        </div>
        <div
          style={{
            position: 'relative',
            display: 'flex',
            // A device wider than the space (a tablet beside the pane) scrolls sideways; `safe`
            // keeps its left edge reachable instead of centring it off-screen.
            justifyContent: 'safe center',
            flex: 1,
            minHeight: 0,
            overflowX: device ? 'auto' : 'hidden',
            overflowY: 'hidden',
            // Presentation's frame backdrop: the muted card colour around the phone.
            background: 'var(--card-muted-bg-color, var(--card-bg-color))',
            visibility: documentShown ? 'hidden' : 'visible',
          }}
        >
          {frameSrc ? (
            <iframe
              key={attempt}
              ref={siteFrame}
              name={PREVIEW_BAR_FRAME_NAME}
              onLoad={() => setFrameLoads((value) => value + 1)}
              title="Preview"
              src={frameSrc}
              allow="clipboard-write"
              style={{
                display: 'block',
                flex: 'none',
                // Shopify's phone frame: a 4px gap above and below (square corners).
                width: device ?? '100%',
                // The Studio's global styles cap iframes at `max-width: 100%`.
                maxWidth: 'none',
                height: device ? 'calc(100% - 8px)' : '100%',
                margin: device ? '4px 0' : 0,
                border: 0,
                background: 'var(--card-bg-color)',
                boxShadow: device ? '0 0 0 1px var(--card-border-color)' : 'none',
                // The resizer's pointer stays with it while dragging over the page.
                pointerEvents: resizing ? 'none' : undefined,
                transition: ['width', 'height', 'margin']
                  .map((property) => `${property} 300ms cubic-bezier(0.2, 0, 0, 1)`)
                  .join(', '),
              }}
            />
          ) : null}
          {pageLoading && <PageSkeleton />}
          {(frameError || connectFailed) && (
            <PageError
              message={frameError}
              enablePath={enablePath}
              pageUrl={frameError ? null : new URL(path ?? initialPath, origin).toString()}
              onRetry={retry}
            />
          )}
        </div>
      </div>
      {(paneOpen || paneLoading) && (
        <div
          data-preview-bar-panel=""
          style={{
            position: 'relative',
            flex: 'none',
            width: paneWidth,
            height: '100%',
            minHeight: 0,
            overflow: 'hidden',
            borderLeft: '1px solid var(--card-border-color)',
            // Narrow: in the page's place, under the bar.
            ...(narrow && {
              position: 'absolute',
              top: PREVIEW_BAR_HEIGHT,
              right: 0,
              bottom: 0,
              left: 0,
              width: 'auto',
              height: 'auto',
              borderLeft: 0,
              visibility: documentShown ? 'visible' : 'hidden',
            }),
          }}
        >
          {!narrow && <PaneResizer width={paneWidth} side="right" resize={paneResize} />}
          {paneOpen ? (
            <PresentationDocumentContext.Provider value={NO_LOCATIONS as never}>
              <WorkspaceContext.Provider value={paneWorkspace}>
                <DocumentPanel
                  structure={structure}
                  stack={stack}
                  onChange={changeStack}
                  onReplace={replaceEntry}
                  onIntent={onIntent}
                  onFocusPath={reportFocus}
                  fallback={<PaneSkeleton />}
                />
              </WorkspaceContext.Provider>
            </PresentationDocumentContext.Provider>
          ) : (
            <PaneSkeleton />
          )}
        </div>
      )}
    </div>
  )
  return (
    <VisualEditorNavigateContext.Provider value={navigatePreview}>
      {layout}
    </VisualEditorNavigateContext.Provider>
  )
}
