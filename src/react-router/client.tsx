/**
 * React Router components: `/react`'s, wired to React Router. `<VisualEditor>` goes in the root
 * route, fed by the root loader's `(await visualEditor.preview(args)).previewEnabled`;
 * `<PreviewBarFrame>` (re-exported from `/react`) renders the bar's route. The host and the bar
 * load only in preview, from dynamic imports, and the bar never reaches the server build.
 */
import {useLocation, useNavigate, useRevalidator} from 'react-router'

import type {PreviewBarPosition} from '../core/protocol'
import type {PreviewChange} from '../host'
import {VisualEditorHost} from '../react'

export type VisualEditorProps = {
  /** Preview mode is on (the root loader's `(await visualEditor.preview(args)).previewEnabled`). */
  enabled: boolean
  /** The bar's route. Default `/__visual-editor`. */
  basePath?: string
  /** Which edge the bar sits on. Default `'bottom'`. */
  position?: PreviewBarPosition
  /** Set `false` to skip live updates from the preview hub. */
  live?: boolean
  /**
   * Called with each live change; defaults to revalidating every loader on the page, one
   * revalidation at a time. `refresh` is that revalidation.
   */
  onLiveChange?: (change: PreviewChange, refresh: () => Promise<void>) => void
}

/**
 * `VisualEditorHost` for React Router: in preview it mounts the bar (in the top window) or answers
 * the Studio's Visual Editor (in its frame), follows the preview hub, revalidates the loaders when
 * content or the perspective changes, and navigates with the router. Renders nothing.
 */
export function VisualEditor(props: VisualEditorProps) {
  const revalidator = useRevalidator()
  const navigate = useNavigate()
  const location = useLocation()
  return (
    <VisualEditorHost
      {...props}
      // Loaders rerun with the new perspective cookie; component state stays. Resolves once the
      // new loader data is in, so the host runs one revalidation at a time.
      refresh={() => revalidator.revalidate()}
      navigate={(href) => navigate(href)}
      path={location.pathname + location.search}
    />
  )
}

export {PreviewBarFrame} from '../react'
