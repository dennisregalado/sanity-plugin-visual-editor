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

export type EditAction = 'tool-link' | null

/**
 * Edit links to the Visual Editor tool, for signed-in editors, unless the link is off. The document
 * pane is the tool's alone: the site bar never opens one.
 */
export function editActionFor({
  signedIn,
  tool,
}: {
  signedIn: boolean
  /** The resolved tool (`visualEditorToolFor`). */
  tool: string | null
}): EditAction {
  return signedIn && tool ? 'tool-link' : null
}
