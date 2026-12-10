/**
 * React Router components. `<VisualEditor>` goes in the root route, fed by the root loader's
 * `(await visualEditor.preview(args)).enabled`; `<PreviewBarFrame>` renders the bar's route. The
 * host code and the bar load only in preview, from dynamic imports, so a published page carries
 * neither.
 *
 * `PreviewBarFrame` imports the bar as `#react-router-bar` (`package.json` `imports`): the bar in
 * the browser, a stub in the server build. React Router bundles a route's dynamic imports into the
 * server build too, so a plain dynamic import of the bar would put it, and the Studio behind it,
 * in the site's Worker.
 */
import {useEffect, useRef, useState} from 'react'
import {useLocation, useNavigate, useRevalidator} from 'react-router'

import type {PreviewBarClientOptions} from '../bar/shell'
import type {PreviewBarData} from '../core/data'
import type {PreviewBarPosition} from '../core/protocol'
import type {PreviewBarHost, PreviewChange} from '../host'

export type VisualEditorProps = {
  /** Preview mode is on (the root loader's `(await visualEditor.preview(args)).enabled`). */
  enabled: boolean
  /** The bar's route. Default `/__visual-editor`. */
  basePath?: string
  /** Which edge the bar sits on. Default `'bottom'`. */
  position?: PreviewBarPosition
  /** Set `false` to skip live updates from the preview hub. */
  live?: boolean
  /** Called with each live change; defaults to revalidating every loader on the page. */
  onLiveChange?: (change: PreviewChange) => void
}

/**
 * Mounts the preview bar (in the top window) or answers the Studio's Visual Editor (in its
 * frame), follows the preview hub, and revalidates loaders when content changes: the loaders run
 * again and read the new result. Renders nothing.
 */
export function VisualEditor({enabled, basePath, position, live, onLiveChange}: VisualEditorProps) {
  const revalidator = useRevalidator()
  const navigate = useNavigate()
  const location = useLocation()
  // The latest of each, without remounting the bar when they change identity.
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
  }, [enabled, basePath, position, live])

  // Keep the bar's path current after client-side navigation.
  useEffect(() => {
    host?.setPath(location.pathname + location.search)
  }, [host, location.pathname, location.search])

  return null
}

/**
 * The bar itself, for the bar's route (`app/routes/__visual-editor.tsx`). `data` is the route's
 * loader data (`visualEditor.loadBar`); it carries the server config (the Studio path, the Visual
 * Editor tool's name, …), so most sites pass nothing else. `options` are the bar's client options
 * (`mountPreviewBar`).
 */
export function PreviewBarFrame({
  data,
  options,
}: {
  data: PreviewBarData
  options?: PreviewBarClientOptions
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    let unmount: (() => void) | undefined
    let cancelled = false
    // The cancellation check runs before mounting, so React's development double-run of effects
    // never mounts two roots on one element.
    void import('#react-router-bar').then(({mountPreviewBar}) => {
      if (!cancelled) unmount = mountPreviewBar(element, data, options)
    })
    return () => {
      cancelled = true
      unmount?.()
    }
  }, [data, options])
  return <div ref={ref} style={{height: '100%'}} />
}
