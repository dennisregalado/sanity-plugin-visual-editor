/** The site bar's Edit button: what it does, from the bar's options and state. */

/** The Studio plugin's default tool name (`visualEditor({name})` in `../studio`). */
export const DEFAULT_VISUAL_EDITOR_TOOL = 'visual-editor'

/**
 * The Visual Editor tool the bar links to. On by default: the Studio side of this plugin always
 * registers the tool (as `visual-editor` unless renamed). `false` turns the link off; `{tool}`
 * names a renamed tool.
 */
export function visualEditorToolFor(option: boolean | {tool?: string} | undefined): string | null {
  if (option === false) return null
  return (typeof option === 'object' && option.tool) || DEFAULT_VISUAL_EDITOR_TOOL
}

export type EditAction = 'site-pane' | 'tool-link' | null

/**
 * Edit opens the Visual Editor tool (`tool-link`) or the document pane beside the page
 * (`site-pane`). A bar set up with the pane (`documentPane` + `studioConfig`) keeps the pane
 * unless `visualEditor` was asked for; the button hides while the pane is open or can't open.
 */
export function editActionFor({
  signedIn,
  visualEditor,
  panelEnabled,
  paneCanOpen,
  paneOpen,
}: {
  signedIn: boolean
  visualEditor: boolean | {tool?: string} | undefined
  panelEnabled: boolean
  paneCanOpen: boolean
  paneOpen: boolean
}): EditAction {
  if (!signedIn) return null
  if (visualEditor) return 'tool-link'
  if (panelEnabled) return paneCanOpen && !paneOpen ? 'site-pane' : null
  return visualEditorToolFor(visualEditor) ? 'tool-link' : null
}
