/**
 * Where the bar's Exit (`studio-home`) goes: the Studio's default tool, as the editor left it.
 *
 * With Sanity's `reactActivityMode` (on by default since sanity 7.1), the tools an editor leaves
 * stay mounted, hidden, and the Studio keeps each one's router state. Going to the workspace's
 * root URL would give the default tool an empty state instead: the Structure tool drops the panes
 * it kept (and with them anything they hold, such as a page preview), then builds them again. Its
 * kept state brings it back as it was, at once, the way the navbar's tool links do.
 */
import {route, type Router, type RouterState} from 'sanity/router'

/** A tool as `useTools()` gives it: only what the Studio's root route needs. */
type ToolLike = {name: string; router?: Router; __internalApplicationType?: string}

/** Tools the Studio's root never resolves to (Sanity's `NON_DEFAULT_ROUTE_TOOL_TYPES`). */
const NON_DEFAULT_ROUTE_TOOL_TYPES = ['sanity/schedules']

/**
 * Params the Studio keeps across tools (Sanity's `STICKY_PARAMS`). Exit takes them from the
 * current URL rather than the kept state: a perspective picked in the Visual Editor stays.
 */
const STICKY_PARAMS = [
  'perspective',
  'excludedPerspectives',
  'displayInlineChanges',
  'sidebar',
  'selectedTask',
  'viewMode',
  'variant',
]

/**
 * The router state the Studio kept for its default tool, or `null` to go to the workspace's root
 * instead (the default tool isn't kept mounted, the feature is off, or the Visual Editor is the
 * default tool itself).
 */
export function studioHomeState<State>(
  tools: readonly ToolLike[],
  currentTool: string,
  inactiveToolStates: ReadonlyMap<string, State> | undefined,
): State | null {
  const home = tools.find(
    (tool) =>
      !tool.__internalApplicationType ||
      !NON_DEFAULT_ROUTE_TOOL_TYPES.includes(tool.__internalApplicationType),
  )
  if (!home || home.name === currentTool) return null
  return inactiveToolStates?.get(home.name) ?? null
}

/**
 * The URL of the default tool as the editor left it, or `null` for the workspace's root. A tool's
 * router is scoped to the tool, so the path comes from the Studio's root route, built the way the
 * Studio builds it (`createRouter`: intents, then `/:tool` scoped to each tool's own router).
 */
export function studioHomePath(
  tools: readonly ToolLike[],
  basePath: string,
  currentTool: string,
  inactiveToolStates: ReadonlyMap<string, RouterState> | undefined,
  currentSearch: string,
): string | null {
  const state = studioHomeState(tools, currentTool, inactiveToolStates)
  if (!state) return null
  const root = route.create(basePath || '/', [
    route.intents('/intent'),
    route.create('/:tool', (params) => {
      const tool = tools.find((current) => current.name === params.tool)
      return tool ? route.scope(tool.name, '/', tool.router) : route.create('/')
    }),
  ])
  const kept = ((state._searchParams as [string, string][] | undefined) ?? []).filter(
    ([key]) => !STICKY_PARAMS.includes(key),
  )
  const sticky = [...new URLSearchParams(currentSearch)].filter(([key]) =>
    STICKY_PARAMS.includes(key),
  )
  try {
    return root.encode({...state, _searchParams: [...kept, ...sticky]})
  } catch {
    // A state the routes can't map (the tool's routes changed): the root, as before.
    return null
  }
}
