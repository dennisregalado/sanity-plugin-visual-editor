/**
 * The Visual Editor pane's `replaceCurrent`: what the Structure tool's pane router does when a
 * plugin swaps the open document (`usePaneRouter().replaceCurrent({id})`), fitted to a pane that
 * follows the page.
 *
 * - The page's document (the root of the stack, the page's main document): the preview goes to the
 *   new document's page, and the pane follows the page there as it always does, so the two stay
 *   in step. Without a page for the document, the entry is replaced in place.
 * - Any other entry (a reference opened on top, a document opened from the bar): replaced in place.
 */
import type {PanelEntry, ReplaceRequest} from '../bar/DocumentPanel'
import {publishedId} from '../bar/pane-state'
import {sameOriginPath} from '../core/paths'

export type ReplaceState = {
  stack: PanelEntry[]
  /** The page's main document, published id. */
  mainDocumentId: string | null
  /** The page in the preview, once it's connected. */
  path: string | null
}

export type ReplaceDependencies = {
  /** Read when needed: the lookups are async, and the stack can move meanwhile. */
  getState: () => ReplaceState
  /** A document's type, for a request without one. */
  resolveType: (id: string) => Promise<string | undefined>
  /** The first page the document is on (`resolve.locations`), or `null`. */
  resolveLocation: (id: string, type: string) => Promise<string | null>
  /** Moves the preview; `entry` is the pane's document once the page's document follows. */
  navigatePreview: (path: string, entry: PanelEntry) => void
  setStack: (update: (stack: PanelEntry[]) => PanelEntry[]) => void
}

/**
 * A location's `href` as a path on the previewed site: root-relative paths, and absolute URLs on
 * `origin`. Anything else (another site) is `null`.
 */
export function previewPath(href: string, origin: string): string | null {
  if (href.startsWith('/')) return sameOriginPath(href)
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return null
  }
  return url.origin === origin ? sameOriginPath(`${url.pathname}${url.search}${url.hash}`) : null
}

/** `stack` with the entry at `index` replaced by `entry`, if that entry is still `expectedId`. */
export function replaceStackEntry(
  stack: PanelEntry[],
  index: number,
  expectedId: string,
  entry: PanelEntry,
): PanelEntry[] {
  if (stack[index]?.id !== expectedId) return stack
  return [...stack.slice(0, index), entry, ...stack.slice(index + 1)]
}

/** Whether the entry at `index` is the page's document: the root, showing the main document. */
export function isPageEntry(state: ReplaceState, index: number) {
  return index === 0 && state.mainDocumentId !== null && state.stack[0]?.id === state.mainDocumentId
}

export async function replacePaneEntry(
  index: number,
  request: ReplaceRequest,
  dependencies: ReplaceDependencies,
): Promise<void> {
  const {getState, resolveType, resolveLocation, navigatePreview, setStack} = dependencies
  const target = getState().stack[index]
  if (!target) return
  // Pane entries use published ids, as the Structure tool's panes do.
  const id = publishedId(request.id)
  const type = request.type ?? (await resolveType(id).catch(() => undefined))
  if (!type) {
    console.warn(`sanity-visual-editor: replaceCurrent: no document type for "${id}"`)
    return
  }
  const entry: PanelEntry = {id, type, params: request.params ?? {}}

  if (isPageEntry(getState(), index)) {
    const path = await resolveLocation(id, type).catch(() => null)
    const state = getState()
    // Still the page's document, and the document's page is another page: the preview goes there,
    // and the pane follows the page.
    if (
      path &&
      path !== state.path &&
      isPageEntry(state, index) &&
      state.stack[0]?.id === target.id
    ) {
      navigatePreview(path, entry)
      return
    }
  }
  setStack((stack) => replaceStackEntry(stack, index, target.id, entry))
}
