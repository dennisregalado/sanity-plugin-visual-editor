/**
 * `useVisualEditorNavigate`: moves the Visual Editor's preview to a page, as Presentation's
 * `usePresentationNavigate` does. In its own module so the plugin's entry can export it without
 * loading the tool.
 */
import {createContext, useContext} from 'react'

/** Moves the preview to `path`, a root-relative path on the previewed site. */
export type VisualEditorNavigate = (path: string) => void

/** @internal Provided by the Visual Editor tool. */
export const VisualEditorNavigateContext = createContext<VisualEditorNavigate | null>(null)

/**
 * Inside the Visual Editor tool (its document pane, the components plugins render there): a
 * function that moves the preview to a page on the site, and the Studio's `?preview=` with it.
 * The pane follows the page's main document (`resolve.mainDocuments`) as it does when the editor
 * browses. Elsewhere (the Structure tool, Presentation): `null`.
 *
 * ```tsx
 * const navigate = useVisualEditorNavigate()
 * navigate?.('/fr/about')
 * ```
 */
export function useVisualEditorNavigate(): VisualEditorNavigate | null {
  return useContext(VisualEditorNavigateContext)
}
