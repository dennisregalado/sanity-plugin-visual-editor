/**
 * The bar's page and the expired-link page as React components, shared by the React framework
 * adapters. React and Sanity UI load only from the dynamic import of the bar module, so a page
 * that doesn't render a frame never downloads them.
 */
import {useEffect, useRef} from 'react'

import type {PreviewBarData, PreviewLinkErrorData} from '../core/data'

type BarModule = typeof import('../bar')

/**
 * Mounts a React root from the lazily loaded bar module into this component's element. The
 * cancellation check runs before mounting, so React's development double-run of effects never
 * mounts two roots on one element.
 */
function useMounted(mount: (bar: BarModule, element: HTMLElement) => () => void, deps: unknown[]) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    let unmount: (() => void) | undefined
    let cancelled = false
    import('../bar').then((bar) => {
      if (!cancelled) unmount = mount(bar, element)
    })
    return () => {
      cancelled = true
      unmount?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  return ref
}

/** The bar itself, for the bar's route (`/__visual-editor`). */
export function PreviewBarFrame({data}: {data: PreviewBarData}) {
  const ref = useMounted(({mountPreviewBar}, element) => mountPreviewBar(element, data), [data])
  return <div ref={ref} style={{height: '100%'}} />
}

/** The expired-link page, for the short-link route's error states. */
export function PreviewLinkErrorFrame(props: PreviewLinkErrorData) {
  const ref = useMounted(
    ({mountPreviewLinkError}, element) => mountPreviewLinkError(element, props),
    [props.expired, props.brand, props.studioPath],
  )
  return <div ref={ref} />
}
