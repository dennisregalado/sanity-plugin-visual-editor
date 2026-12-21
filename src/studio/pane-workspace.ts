import type {Workspace} from 'sanity'

import type {PreviewBarLanguage} from '../core/languages'

/**
 * The workspace the tool's document pane reads. With the bar's market picker (the site has two
 * languages or more), the document header's language filter is redundant beside it: it's
 * sanity-plugin-markets' picker, or any other plugin's, and it's left out of this pane only, as
 * Presentation's locations banner is beside the page. Other Studio tools keep it.
 */
export function paneWorkspaceFor(
  workspace: Workspace,
  barLanguages: PreviewBarLanguage[] | null,
): Workspace {
  if (!barLanguages?.length) return workspace
  return {...workspace, document: {...workspace.document, unstable_languageFilter: () => []}}
}
