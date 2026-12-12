'use client'
/**
 * React components for any router (TanStack Start, React Router, …): `VisualEditorHost` in the
 * root layout mounts the bar over the site in preview mode, and `PreviewBarFrame` renders the
 * bar's own page. Both load the bar only in the browser, so the host stays a few KB.
 *
 * `PreviewBarFrame` imports the bar as `#visual-editor-bar` (`package.json` `imports`): the bar in
 * the browser, a stub in server builds (Node, and Workers, which also match `browser`). A server
 * bundler includes a component's dynamic imports even though effects never run there, so a plain
 * `import('../bar')` would put the bar and the Studio behind it in the site's server bundle.
 */
import {useEffect, useRef, useState} from 'react'

import type {PreviewBarData} from '../core/data'
import type {PreviewBarClientOptions} from '../bar/shell'
import type {PreviewBarPosition} from '../core/protocol'
import type {PreviewBarHost, PreviewChange} from '../host'

export type VisualEditorHostProps = {
  /** Preview mode is on (from the server: `visualEditor.preview(request)`'s `previewEnabled`). */
  enabled: boolean
  /**
   * Reruns the page's data in place, no reload, and returns a promise that settles once the new
   * data is on the page: TanStack Router `router.invalidate({sync: true})` (plain `invalidate()`
   * resolves before the loaders have run), React Router `revalidator.revalidate()`. Refreshes run
   * one at a time, and a burst of changes while one runs is picked up by one more.
   */
  refresh: () => unknown
  /** Client-side navigation to a root-relative href (`router.navigate({href})`). */
  navigate: (href: string) => unknown
  /** The current path and query; the bar follows it after client-side navigation. */
  path: string
  /** The bar's route. Default `/__visual-editor`. */
  basePath?: string
  /** Which edge the bar sits on. Default `'bottom'`. */
  position?: PreviewBarPosition
  /** Follow the realtime preview hub and `refresh` when a change arrives. Default `true`. */
  live?: boolean
  /**
   * Called with each live change in place of `refresh`. `refresh` is the host's: one at a time,
   * as live changes are refreshed by default.
   */
  onLiveChange?: (change: PreviewChange, refresh: () => Promise<void>) => void
}

/**
 * `connectVisualEditor` as a component: in preview it mounts the bar in the top window (or answers
 * the Studio's Visual Editor tool in its frame), follows the preview hub, and keeps the bar's path
 * current. Renders nothing.
 */
export function VisualEditorHost({
  enabled,
  refresh,
  navigate,
  path,
  basePath,
  position,
  live,
  onLiveChange,
}: VisualEditorHostProps) {
  const [host, setHost] = useState<PreviewBarHost | null>(null)
  // The host outlives renders; it always calls the current callbacks.
  const callbacks = useRef({refresh, navigate, onLiveChange})
  callbacks.current = {refresh, navigate, onLiveChange}

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    let mounted: PreviewBarHost | undefined
    import('../host').then(({connectVisualEditor}) => {
      if (cancelled) return
      mounted = connectVisualEditor({
        enabled: true,
        basePath,
        position,
        live,
        refresh: () => callbacks.current.refresh(),
        navigate: (href) => callbacks.current.navigate(href),
        onLiveChange: (change, refresh) => {
          const handler = callbacks.current.onLiveChange
          if (handler) handler(change, refresh)
          else void refresh()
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

  useEffect(() => {
    host?.setPath(path)
  }, [host, path])

  return null
}

type BarModule = Pick<typeof import('../bar'), 'mountPreviewBar'>

/**
 * The bar itself, for the bar's route (`/__visual-editor`). `data` is the server's
 * `visualEditor.loadBar(request)` and carries the server config (the Studio path, the Visual
 * Editor tool's name, …), so most sites pass nothing else. Remounts when `data` changes. The
 * frame is transparent: keep site chrome out of this route's layout.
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
    ;(import('#visual-editor-bar') as Promise<BarModule>).then(({mountPreviewBar}) => {
      if (!cancelled) unmount = mountPreviewBar(element, data, options)
    })
    return () => {
      cancelled = true
      unmount?.()
    }
  }, [data, options])
  return <div ref={ref} style={{height: '100%'}} />
}
