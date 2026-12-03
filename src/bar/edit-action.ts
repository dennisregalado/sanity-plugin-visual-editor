/** The site bar's Edit button: what it does, from the bar's options, data and state. */

import {DEFAULT_VISUAL_EDITOR_TOOL} from '../core/protocol'

export {DEFAULT_VISUAL_EDITOR_TOOL}

/** The bar's client `visualEditor` option (`PreviewBarClientOptions`). */
export type VisualEditorOption = boolean | {tool?: string} | undefined

/**
 * The Visual Editor tool the bar links to, or `null` for no link. The client option wins when set
 * (`false`: no link; `{tool}`: that tool); otherwise the server's `visualEditorTool` from the bar's
 * data (`null`: no link); otherwise `visual-editor`, the name the Studio plugin registers unless
 * renamed.
 */
export function visualEditorToolFor(
  option: VisualEditorOption,
  fromData?: string | null,
): string | null {
  if (option === false) return null
  if (typeof option === 'object' && option.tool) return option.tool
  // `true` or `{}` asks for the link even if the server turned it off.
  if (option) return fromData || DEFAULT_VISUAL_EDITOR_TOOL
  if (fromData === null) return null
  return fromData || DEFAULT_VISUAL_EDITOR_TOOL
}

export type EditAction = 'site-pane' | 'tool-link' | null

/**
 * Edit opens the Visual Editor tool (`tool-link`) or the document pane beside the page
 * (`site-pane`). A bar set up with the pane (`documentPane` + `studioConfig`) keeps the pane
 * unless the client's `visualEditor` option asked for the tool; the button hides while the pane is
 * open or can't open. `tool` is the resolved tool (`visualEditorToolFor`).
 */
export function editActionFor({
  signedIn,
  visualEditor,
  tool,
  panelEnabled,
  paneCanOpen,
  paneOpen,
}: {
  signedIn: boolean
  visualEditor: VisualEditorOption
  tool: string | null
  panelEnabled: boolean
  paneCanOpen: boolean
  paneOpen: boolean
}): EditAction {
  if (!signedIn) return null
  if (visualEditor && tool) return 'tool-link'
  if (panelEnabled) return paneCanOpen && !paneOpen ? 'site-pane' : null
  return tool ? 'tool-link' : null
}
