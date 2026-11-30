/**
 * React Router (and Hydrogen) components. `<VisualEditor>` goes in the root route, fed by the
 * root loader's `preview.props`; `<PreviewBarFrame>` renders the bar's route. The host code and
 * the bar load only in preview, from dynamic imports.
 */
import {useEffect, useRef, useState} from 'react'
import {useLocation, useNavigate, useRevalidator} from 'react-router'

import type {PreviewBarPosition} from '../core/protocol'
import type {PreviewBarHost, PreviewChange} from '../host'

export type VisualEditorProps = {
  /** Preview mode is on (the root loader's `preview.props.enabled`). */
  enabled: boolean
  /** The bar's route. Default `/__visual-editor`. */
  basePath?: string
  /**
   * The hub is remote (`preview.props.direct`): the browser asks for hub URLs before opening its
   * socket. Leave it unset on Cloudflare.
   */
  direct?: boolean
  /** Which edge the bar sits on. Default `'bottom'`. */
  position?: PreviewBarPosition
  /** Set `false` to skip live updates from the preview hub. */
  live?: boolean
  /** Called with each live change; defaults to revalidating every loader on the page. */
  onLiveChange?: (change: PreviewChange) => void
}

/**
 * Mounts the preview bar (in the top window) or answers the Studio's Visual Editor (in its
 * frame), follows the preview hub, and revalidates loaders when content changes. Renders
 * nothing.
 */
export function VisualEditor({
  enabled,
  basePath,
  direct,
  position,
  live,
  onLiveChange,
}: VisualEditorProps) {
  const revalidator = useRevalidator()
  const navigate = useNavigate()
  const location = useLocation()
  // The latest of each, without re-mounting the bar when they change identity.
  const latest = useRef({revalidator, navigate, onLiveChange})
  latest.current = {revalidator, navigate, onLiveChange}
  const [host, setHost] = useState<PreviewBarHost | null>(null)

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    let mounted: PreviewBarHost | undefined
    void import('../host').then(({connectVisualEditor}) => {
      if (cancelled) return
      mounted = connectVisualEditor({
        enabled: true,
        basePath,
        direct,
        position,
        live,
        // Loaders rerun with the new perspective cookie; component state stays.
        refresh: () => latest.current.revalidator.revalidate(),
        navigate: (href) => latest.current.navigate(href),
        onLiveChange: (change) => {
          const handler = latest.current.onLiveChange
          if (handler) handler(change)
          else void latest.current.revalidator.revalidate()
        },
      })
      setHost(mounted)
    })
    return () => {
      cancelled = true
      mounted?.destroy()
      setHost(null)
    }
  }, [enabled, basePath, direct, position, live])

  // Keep the bar's path current after client-side navigation.
  useEffect(() => {
    host?.setPath(location.pathname + location.search)
  }, [host, location.pathname, location.search])

  return null
}

export {PreviewBarFrame, PreviewLinkErrorFrame} from '../react/frames'
