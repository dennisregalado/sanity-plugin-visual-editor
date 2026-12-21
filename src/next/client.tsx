'use client'
/**
 * Next.js client components. `PreviewBarHost` goes in the site's root layout (rendered only in
 * draft mode) and follows the realtime preview hub when given a live ticket; `PreviewBarFrame` and
 * `PreviewLinkErrorFrame` render the bar's page and the expired-link page. React and Sanity UI load only from the frames' dynamic imports, so the host
 * stays a few KB.
 *
 * The frames import the bar as `#next-bar` (`package.json` `imports`): the bar in the browser, a
 * stub everywhere else. Next bundles a client component's dynamic imports into the server build
 * too, so a plain dynamic import of `../bar` would put the bar and the Studio behind it in the
 * site's Worker.
 */
import {usePathname, useRouter} from 'next/navigation'
import {useEffect, useRef, useState, useTransition} from 'react'

import type {PreviewBarData, PreviewLinkErrorData} from '../core/data'
import type {PreviewBarClientOptions} from '../bar/shell'
import {isPreviewBarFrame} from '../core/protocol'
import {isTopWindow, type PreviewBarHost as Host} from '../host'
import {createHiddenSignal} from '../host/preview-events'
import type {LiveTicket} from './index'
import {ticketExpires, ticketHub, TICKET_RENEW_MS} from './live-ticket'

/**
 * Mounts the bar's frame in the top window while draft mode is on. In the Studio's Visual Editor
 * tool's frame (`isPreviewBarFrame()`), it answers the tool instead (`mountPreviewBarFrame`): the
 * tool shows its own bar above the page. Other frames are skipped.
 *
 * With `live` (`await visualEditor.live()`), it follows the realtime preview hub and calls
 * `router.refresh()` when a result the page read changes: the Server Components run again and
 * read the new result from the hub. One refresh at a time (the host's `refresh`), for live changes
 * and the bar's perspective switches alike; changes that arrive meanwhile are picked up by one
 * more. Each reconnect sends the ticket the page last rendered, and a tab idle for nearly a
 * ticket's lifetime refreshes for a new one.
 */
export function PreviewBarHost({basePath, live}: {basePath?: string; live?: LiveTicket | null}) {
  const router = useRouter()
  const pathname = usePathname()
  const [host, setHost] = useState<Host | null>(null)
  const [refreshing, startRefresh] = useTransition()
  // The refresh outlives renders; it always refreshes with the current router.
  const routerRef = useRef(router)
  routerRef.current = router
  /** Refreshes waiting for the refreshed page to commit. */
  const waiting = useRef(new Set<() => void>())
  const settle = () => {
    for (const done of waiting.current) done()
    waiting.current.clear()
  }
  /** `router.refresh()`, settling once the refreshed page has committed (see below). */
  const runRefresh = useRef(
    () =>
      new Promise<void>((resolve) => {
        waiting.current.add(resolve)
        startRefresh(() => routerRef.current.refresh())
      }),
  ).current

  // A refreshed page has committed when the server's render stamp changes. (The transition alone
  // isn't enough: Next ends it before the new page arrives.) Without a stamp (an older server),
  // fall back to the transition.
  const rendered = live?.rendered
  useEffect(() => {
    if (rendered) settle()
  }, [rendered])
  useEffect(() => {
    if (!rendered && !refreshing) settle()
  }, [rendered, refreshing])
  useEffect(() => settle, [])

  // In the Visual Editor tool's frame: hidden while the Studio keeps the tool mounted behind
  // another tool, when the live connection may go (see `subscribePreviewEvents`).
  const [frameHidden] = useState(createHiddenSignal)

  // The ticket changes hourly (and with the perspective); the socket only moves with its hub.
  const hub = ticketHub(live?.ticket)
  const ticket = useRef(live?.ticket)
  ticket.current = live?.ticket

  useEffect(() => {
    if (!host || !hub || !ticket.current) return
    let cancelled = false
    let stop: (() => void) | undefined
    import('../host').then(({subscribePreviewEvents}) => {
      if (cancelled) return
      stop = subscribePreviewEvents(() => void host.refresh(), {
        // Read at every connect and poll: a reconnect sends the ticket the page last rendered.
        params: (): Record<string, string> => (ticket.current ? {ticket: ticket.current} : {}),
        onStatus: (status) => host.setLiveStatus(status),
        hidden: frameHidden,
      })
    })
    return () => {
      cancelled = true
      stop?.()
    }
  }, [host, hub, frameHidden])

  // Every refresh renders a new ticket, but a tab nobody edits for longer than a ticket lasts
  // (12 hours) would reconnect with an expired one: refresh the page shortly before then.
  const expires = ticketExpires(live?.ticket)
  useEffect(() => {
    if (!host || !hub || !expires) return
    const renew = setTimeout(
      () => void host.refresh(),
      Math.max(0, expires - TICKET_RENEW_MS - Date.now()),
    )
    return () => clearTimeout(renew)
  }, [host, hub, expires])

  useEffect(() => {
    const frame = isPreviewBarFrame()
    if (!frame && !isTopWindow()) return
    let cancelled = false
    let mounted: Host | undefined
    import('../host').then(({mountPreviewBarHost, mountPreviewBarFrame}) => {
      if (cancelled) return
      const options = {
        // Server components rerun with the new perspective cookie; client state stays.
        refresh: runRefresh,
        navigate: (href: string) => router.push(href),
      }
      mounted = frame
        ? mountPreviewBarFrame({
            ...options,
            onVisibilityChange: (visible) => frameHidden.set(!visible),
          })
        : mountPreviewBarHost({...options, basePath})
      setHost(mounted)
    })
    return () => {
      cancelled = true
      mounted?.destroy()
      setHost(null)
    }
  }, [basePath, router, runRefresh, frameHidden])

  // Keep the bar's path current after client-side navigation.
  useEffect(() => {
    host?.setPath(window.location.pathname + window.location.search)
  }, [host, pathname])

  return null
}

type BarModule = Pick<typeof import('../bar'), 'mountPreviewBar' | 'mountPreviewLinkError'>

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
    ;(import('#next-bar') as Promise<BarModule>).then((bar) => {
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

/**
 * The bar itself, for `app/__visual-editor/page.tsx`. `data` carries the server config (the Studio
 * path, the Visual Editor tool's name, …), so most sites pass nothing else. `options` are the
 * bar's client options (`mountPreviewBar`); functions such as `studioConfig` can't cross from a
 * Server Component, so pass those from a client component that renders this one.
 */
export function PreviewBarFrame({
  data,
  options,
}: {
  data: PreviewBarData
  options?: PreviewBarClientOptions
}) {
  const ref = useMounted(
    ({mountPreviewBar}, element) => mountPreviewBar(element, data, options),
    [data, options],
  )
  return <div ref={ref} style={{height: '100%'}} />
}

/** The expired-link page, for `/p/[code]` and its `not-found.tsx`. */
export function PreviewLinkErrorFrame(props: PreviewLinkErrorData) {
  const ref = useMounted(
    ({mountPreviewLinkError}, element) => mountPreviewLinkError(element, props),
    [props.expired, props.brand, props.studioPath],
  )
  return <div ref={ref} />
}
