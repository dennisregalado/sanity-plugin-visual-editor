/**
 * The site's host (`sanity-plugin-visual-editor/host`) frames the bar's route, which renders the React bar
 * (`sanity-plugin-visual-editor/bar`) with `@sanity/ui`. Only this protocol is shared, so the site never
 * imports React or Sanity UI. Both sides post to, and accept from, this origin and their
 * counterpart window only.
 */
import type {NodeLabel} from './node-labels'
import {isSameOriginPath} from './paths'
import {MAX_EDIT_PATH_LENGTH, type SanityNode} from './sanity-node'

/** Most nodes one `describe` or `labels` message carries. */
export const MAX_DESCRIBE_NODES = 500

/** Default route for the framed bar; its endpoints live under it (`/__visual-editor/resolve`, …). */
export const PREVIEW_BAR_ROUTE = '/__visual-editor'

/**
 * Query parameter on storefront URLs loaded as Studio thumbnails: suppresses preview mode,
 * overlays, and storefront analytics so editors see published content cleanly.
 */
export const STUDIO_PREVIEW_PARAM = 'studio-preview'

/** Visible height of the bar in CSS pixels; the host reserves this much at the bottom of the page. */
export const PREVIEW_BAR_HEIGHT = 50

/**
 * With the document pane open, the page (and the bar) keep at least this many CSS pixels beside
 * it. On a narrower viewport the pane overlays the page instead, above a full-width bar.
 */
export const PREVIEW_PANEL_MIN_PAGE_WIDTH = 360

/** Which edge of the viewport the document pane sits on. */
export type PaneSide = 'left' | 'right'

/** Which edge of the viewport the bar sits on. */
export type PreviewBarPosition = 'top' | 'bottom'

/**
 * The host tells the framed bar its position in the frame's URL (`/__visual-editor?position=top`), so
 * the bar renders in place from its first frame.
 */
export const PREVIEW_BAR_POSITION_PARAM = 'position'

export function readPreviewBarPosition(search: string): PreviewBarPosition {
  return new URLSearchParams(search).get(PREVIEW_BAR_POSITION_PARAM) === 'top' ? 'top' : 'bottom'
}

/**
 * Where the bar is framed: on the site (by `sanity-plugin-visual-editor/host`) or in the Studio's Visual
 * Editor tool (`sanity-plugin-visual-editor/studio`), which passes `?context=tool` in the frame's URL.
 */
export type PreviewBarContext = 'site' | 'tool'

/**
 * The Visual Editor tool's default name, in its Studio URL (`/studio/visual-editor`). The Studio
 * plugin registers it under this name unless `visualEditor({name})` renames it; the site's server
 * config (`visualEditorTool`) and the bar fall back to the same name.
 */
export const DEFAULT_VISUAL_EDITOR_TOOL = 'visual-editor'

export const PREVIEW_BAR_CONTEXT_PARAM = 'context'

export function readPreviewBarContext(search: string): PreviewBarContext {
  return new URLSearchParams(search).get(PREVIEW_BAR_CONTEXT_PARAM) === 'tool' ? 'tool' : 'site'
}

/**
 * The Visual Editor tool frames the site under this window name. It survives navigation inside
 * the frame, so the site can tell it's in the tool (not another embed) on every page.
 */
export const PREVIEW_BAR_FRAME_NAME = 'sanity-plugin-visual-editor-frame'

/**
 * Whether this window is the site framed by the Visual Editor tool, where the page reads like a
 * normal preview tab and mounts `mountPreviewBarFrame` instead of the host.
 */
export function isPreviewBarFrame() {
  return (
    typeof window !== 'undefined' &&
    window.self !== window.top &&
    window.name === PREVIEW_BAR_FRAME_NAME
  )
}

/** The Visual Editor's viewport sizes. */
export type PreviewBarViewport = 'desktop' | 'tablet' | 'mobile'

/** A document to open in the Visual Editor's pane; a new one carries its template. */
export type PreviewBarDocument = {
  id: string
  type: string
  template?: string
  templateParameters?: Record<string, unknown>
}

/** The bar's perspective as a menu selection: the chosen layer and the hidden ones. */
export type PreviewBarSelection = {selected: string; excluded: string[]}

export type PreviewBarMessage =
  /** Bar → host, once mounted: asks for the current storefront path. */
  | {type: 'sanity-visual-editor:ready'}
  /** Bar → host: hide the bar until the next full page load (preview mode stays on). */
  | {type: 'sanity-visual-editor:hide'}
  /** Bar → host: the perspective menu opened or closed; the host grows the frame so it fits. */
  | {type: 'sanity-visual-editor:menu'; open: boolean}
  /** Bar → host: the perspective cookie changed; rerun every query and load in place. */
  | {type: 'sanity-visual-editor:refresh'}
  /** Host → bar: the storefront finished refreshing after `refresh`. */
  | {type: 'sanity-visual-editor:refreshed'}
  /** Host → bar: the storefront path and query, sent on `ready` and after every navigation. */
  | {type: 'sanity-visual-editor:path'; path: string}
  /** Host → bar: ⌘K / Ctrl+K was pressed on the storefront page; open search. */
  | {type: 'sanity-visual-editor:search'}
  /** Bar → host: a search result was chosen; navigate the storefront there (client-side). */
  | {type: 'sanity-visual-editor:navigate'; href: string}
  /** Bar → Visual Editor tool: open this document in the tool's pane (Edit, Create new document). */
  | {type: 'sanity-visual-editor:open-document'; document: PreviewBarDocument}
  /**
   * Visual Editor tool → bar: the tool's pane opened or closed (Edit hides while it's open), and
   * whether the page has a document to edit (Edit shows only then).
   */
  | {
      type: 'sanity-visual-editor:editor-state'
      open: boolean
      available?: boolean
      /**
       * The tool is too narrow for the pane beside the page: one shows at a time, and Edit stays,
       * pressed while the document shows, and toggles between them (`close-editor` goes back).
       */
      toggle?: boolean
    }
  /** Visual Editor tool → bar: the current page's document (the page picker previews it), if any. */
  | {type: 'sanity-visual-editor:page-document'; document: {id: string; type: string} | null}
  /** Bar → Visual Editor tool: Edit was clicked; open the page's document in the pane. */
  | {type: 'sanity-visual-editor:open-editor'}
  /** Bar → Visual Editor tool: Edit was clicked again (narrow, `toggle`); show the page. */
  | {type: 'sanity-visual-editor:close-editor'}
  /** Bar → Visual Editor tool: show the site at desktop width, as a 768px tablet or a 375px phone. */
  | {type: 'sanity-visual-editor:viewport'; mode: PreviewBarViewport}
  /** Bar → Visual Editor tool: the bar's perspective changed; the Studio follows it. */
  | {type: 'sanity-visual-editor:perspective'; selection: PreviewBarSelection}
  /** Visual Editor tool → bar: the Studio's perspective changed (pane chips, navbar); switch to it. */
  | {type: 'sanity-visual-editor:set-perspective'; selection: PreviewBarSelection}
  /** Bar → Visual Editor tool: the logo was clicked; go to the Studio (its router, no reload). */
  | {type: 'sanity-visual-editor:studio-home'}
  /**
   * Bar → Visual Editor tool: a Studio link in the bar was clicked (the perspective's release or
   * the releases tool). `path` is under the workspace, e.g. `/releases/<id>?perspective=<id>`;
   * the tool opens it through the Studio's router, no reload.
   */
  | {type: 'sanity-visual-editor:studio-link'; path: string}
  /** Site framed by the Visual Editor tool → tool: its path and query, on load and navigation. */
  | {type: 'sanity-visual-editor:frame-path'; path: string}
  /**
   * Site framed by the Visual Editor tool → tool: an element marked with `data-sanity` was clicked
   * while the inspector is on (click-to-edit, `sanity-plugin-visual-editor/host`'s overlay). Open `id` in the document pane
   * at `path`, which is in Sanity's URL form as written in the attribute (`sections:k1.heading`);
   * `toPanePath` turns it into the pane's `path` param. The page's own document opens at the path
   * (an array item opens its editor, a field gets focus); any other document goes on the pane's
   * stack.
   */
  | {type: 'sanity-visual-editor:edit'; id: string; documentType: string; path: string}
  /**
   * Visual Editor tool → framed site: the document pane focused a field (`path` in
   * URL form) of document `id`; the overlay outlines the elements that show it and scrolls one into
   * view. Empty `id` and `path` clear it.
   */
  | {type: 'sanity-visual-editor:focus'; id: string; path: string}
  /**
   * Bar → Visual Editor tool → framed site: the inspector (the bar's "Activate inspector" button or
   * ⌘⇧I) turned click-to-edit on or off. The tool resends it after every page load in the frame.
   * `flash`: the editor just turned it on, so the page briefly outlines everything editable.
   */
  | {type: 'sanity-visual-editor:inspector'; active: boolean; flash?: boolean}
  /**
   * Visual Editor tool → framed site: the tool was hidden or shown. With Sanity's
   * `reactActivityMode` the Studio keeps the tool mounted, hidden, while the editor is in another
   * tool, and the framed page keeps running; hidden a while, it lets its live connection go, and
   * takes it up again from where it was once shown.
   */
  | {type: 'sanity-visual-editor:visibility'; visible: boolean}
  /** Framed site → Visual Editor tool → bar: ⌘⇧I was pressed on the page; toggle the inspector. */
  | {type: 'sanity-visual-editor:toggle-inspector'}
  /**
   * Framed site → Visual Editor tool: label these `data-sanity` nodes (field titles
   * from the Studio's schema) and check that their paths resolve. Answered with `labels`.
   */
  | {type: 'sanity-visual-editor:describe'; nodes: SanityNode[]}
  /** Visual Editor tool → framed site: the answer to `describe`. */
  | {type: 'sanity-visual-editor:labels'; labels: NodeLabel[]}
  /**
   * Host → bar: how the storefront is following the preview hub. `connected` is a WebSocket;
   * `polling` is the degraded long-poll fallback; `offline` means live updates are paused while
   * retrying. The bar turns critical while `offline`, with a looping reconnect bar, and announces recovery.
   */
  | {type: 'sanity-visual-editor:live-status'; status: 'connected' | 'polling' | 'offline'}

/** ⌘⇧I / Ctrl+Shift+I: the inspector's shortcut, in the bar and on the framed page. */
export function isInspectorShortcut(event: {
  key: string
  code?: string
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  repeat?: boolean
}) {
  return (
    (event.key.toLowerCase() === 'i' || event.code === 'KeyI') &&
    (event.metaKey || event.ctrlKey) &&
    event.shiftKey &&
    !event.altKey &&
    !event.repeat
  )
}

export function isPreviewBarMessage(data: unknown): data is PreviewBarMessage {
  if (typeof data !== 'object' || data === null || !('type' in data)) return false
  switch (data.type) {
    case 'sanity-visual-editor:ready':
    case 'sanity-visual-editor:hide':
    case 'sanity-visual-editor:refresh':
    case 'sanity-visual-editor:refreshed':
    case 'sanity-visual-editor:search':
    case 'sanity-visual-editor:studio-home':
    case 'sanity-visual-editor:open-editor':
    case 'sanity-visual-editor:close-editor':
    case 'sanity-visual-editor:toggle-inspector':
      return true
    case 'sanity-visual-editor:inspector':
      return (
        'active' in data &&
        typeof data.active === 'boolean' &&
        (!('flash' in data) || data.flash === undefined || typeof data.flash === 'boolean')
      )
    case 'sanity-visual-editor:navigate':
      return 'href' in data && isRootRelative(data.href)
    case 'sanity-visual-editor:menu':
      return 'open' in data && typeof data.open === 'boolean'
    case 'sanity-visual-editor:visibility':
      return 'visible' in data && typeof data.visible === 'boolean'
    case 'sanity-visual-editor:path':
    case 'sanity-visual-editor:frame-path':
      // Root-relative only: the bar builds its Studio links from it.
      return 'path' in data && isRootRelative(data.path)
    case 'sanity-visual-editor:page-document':
      return (
        'document' in data &&
        (data.document === null ||
          (typeof data.document === 'object' &&
            typeof (data.document as Record<string, unknown>).id === 'string' &&
            typeof (data.document as Record<string, unknown>).type === 'string'))
      )
    case 'sanity-visual-editor:studio-link':
      return 'path' in data && typeof data.path === 'string' && data.path.startsWith('/')
    case 'sanity-visual-editor:open-document':
      return 'document' in data && isDocument(data.document)
    case 'sanity-visual-editor:editor-state':
      return (
        'open' in data &&
        typeof data.open === 'boolean' &&
        (!('available' in data) ||
          data.available === undefined ||
          typeof data.available === 'boolean') &&
        (!('toggle' in data) || data.toggle === undefined || typeof data.toggle === 'boolean')
      )
    case 'sanity-visual-editor:viewport':
      return (
        'mode' in data &&
        (data.mode === 'desktop' || data.mode === 'tablet' || data.mode === 'mobile')
      )
    case 'sanity-visual-editor:perspective':
    case 'sanity-visual-editor:set-perspective':
      return 'selection' in data && isSelection(data.selection)
    case 'sanity-visual-editor:edit':
      return (
        'id' in data &&
        isNonEmptyString(data.id) &&
        'documentType' in data &&
        isNonEmptyString(data.documentType) &&
        'path' in data &&
        isNonEmptyString(data.path) &&
        data.path.length <= MAX_EDIT_PATH_LENGTH
      )
    case 'sanity-visual-editor:focus':
      return (
        'id' in data &&
        typeof data.id === 'string' &&
        'path' in data &&
        typeof data.path === 'string' &&
        data.path.length <= MAX_EDIT_PATH_LENGTH
      )
    case 'sanity-visual-editor:describe':
      return (
        'nodes' in data &&
        Array.isArray(data.nodes) &&
        data.nodes.length <= MAX_DESCRIBE_NODES &&
        data.nodes.every(isNode)
      )
    case 'sanity-visual-editor:labels':
      return (
        'labels' in data &&
        Array.isArray(data.labels) &&
        data.labels.length <= MAX_DESCRIBE_NODES &&
        data.labels.every(isLabel)
      )
    case 'sanity-visual-editor:live-status':
      return (
        'status' in data &&
        (data.status === 'connected' || data.status === 'polling' || data.status === 'offline')
      )
    default:
      return false
  }
}

function isNode(value: unknown): value is SanityNode {
  if (typeof value !== 'object' || value === null) return false
  const node = value as Record<string, unknown>
  return (
    isNonEmptyString(node.id) &&
    isNonEmptyString(node.type) &&
    isNonEmptyString(node.path) &&
    node.path.length <= MAX_EDIT_PATH_LENGTH
  )
}

function isLabel(value: unknown): value is NodeLabel {
  if (typeof value !== 'object' || value === null) return false
  const label = value as Record<string, unknown>
  return (
    isNonEmptyString(label.id) &&
    isNonEmptyString(label.path) &&
    label.path.length <= MAX_EDIT_PATH_LENGTH &&
    typeof label.label === 'string' &&
    label.label.length <= 200 &&
    (label.missing === undefined || typeof label.missing === 'boolean')
  )
}

function isDocument(value: unknown): value is PreviewBarDocument {
  if (typeof value !== 'object' || value === null) return false
  const doc = value as Record<string, unknown>
  return (
    typeof doc.id === 'string' &&
    doc.id.length > 0 &&
    typeof doc.type === 'string' &&
    doc.type.length > 0 &&
    (doc.template === undefined || typeof doc.template === 'string') &&
    (doc.templateParameters === undefined ||
      (typeof doc.templateParameters === 'object' && doc.templateParameters !== null))
  )
}

function isSelection(value: unknown): value is PreviewBarSelection {
  if (typeof value !== 'object' || value === null) return false
  const selection = value as Record<string, unknown>
  return (
    typeof selection.selected === 'string' &&
    Array.isArray(selection.excluded) &&
    selection.excluded.every((id) => typeof id === 'string')
  )
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

/** Same-site paths only: the bar builds links from them and the host navigates to them. */
function isRootRelative(value: unknown): value is string {
  return isSameOriginPath(value)
}
