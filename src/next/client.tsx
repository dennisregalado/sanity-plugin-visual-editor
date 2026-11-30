'use client'
/**
 * Next.js client components. `PreviewBarHost` goes in the site's root layout (rendered only in
 * draft mode) and follows the realtime preview hub when given a live ticket; `PreviewBarFrame` and
 * `PreviewLinkErrorFrame` render the bar's page and the expired-link page. React and Sanity UI load only from the frames' dynamic imports, so the host
 * stays a few KB.
 */
import {usePathname, useRouter} from 'next/navigation'
import {useCallback, useEffect, useRef, useState, useTransition} from 'react'

import {isPreviewBarFrame} from '../core/protocol'
import {isTopWindow, type PreviewBarHost as Host} from '../host'
import type {LiveTicket} from './index'

/** The hub a ticket names (`<hub>.<expires>.<signature>`), to tell when the tab must move. */
function ticketHub(ticket: string | undefined) {
  if (!ticket) return null
  const last = ticket.lastIndexOf('.')
  const middle = ticket.lastIndexOf('.', last - 1)
  return middle > 0 ? ticket.slice(0, middle) : null
}

/**
 * Mounts the bar's frame in the top window while draft mode is on. In the Studio's Visual Editor
 * tool's frame (`isPreviewBarFrame()`), it answers the tool instead (`mountPreviewBarFrame`): the
 * tool shows its own bar above the page. Other frames are skipped.
 *
 * With `live` (`await visualEditor.live()`), it follows the realtime preview hub and calls
 * `router.refresh()` when a result the page read changes: the Server Components run again and
 * read the new result from the hub. One refresh at a time; changes that arrive meanwhile are
 * picked up by one more.
 */
export function PreviewBarHost({basePath, live}: {basePath?: string; live?: LiveTicket | null}) {
  const router = useRouter()
  const pathname = usePathname()
  const [host, setHost] = useState<Host | null>(null)
  const [refreshing, startRefresh] = useTransition()
  const refreshingRef = useRef(false)
  const stale = useRef(false)
  refreshingRef.current = refreshing

  const refresh = useCallback(() => {
    if (refreshingRef.current) {
      stale.current = true
      return
    }
    startRefresh(() => router.refresh())
  }, [router])

  useEffect(() => {
    if (refreshing || !stale.current) return
    stale.current = false
    startRefresh(() => router.refresh())
  }, [refreshing, router])

  // The ticket changes hourly (and with the perspective); the socket only moves with its hub.
  const hub = ticketHub(live?.ticket)
  const direct = live?.direct === true
  const ticket = useRef(live?.ticket)
  ticket.current = live?.ticket

  useEffect(() => {
    if (!host || !hub || !ticket.current) return
    let cancelled = false
    let stop: (() => void) | undefined
    const params = {ticket: ticket.current}
    import('../host').then(({subscribePreviewEvents}) => {
      if (cancelled) return
      stop = subscribePreviewEvents(refresh, {
        params,
        direct,
        onStatus: (status) => host.setLiveStatus(status),
      })
    })
    return () => {
      cancelled = true
      stop?.()
    }
  }, [host, hub, direct, refresh])

  useEffect(() => {
    const frame = isPreviewBarFrame()
    if (!frame && !isTopWindow()) return
    let cancelled = false
    let mounted: Host | undefined
    import('../host').then(({mountPreviewBarHost, mountPreviewBarFrame}) => {
      if (cancelled) return
      const options = {
        // Server components rerun with the new perspective cookie; client state stays.
        refresh: () => router.refresh(),
        navigate: (href: string) => router.push(href),
      }
      mounted = frame ? mountPreviewBarFrame(options) : mountPreviewBarHost({...options, basePath})
      setHost(mounted)
    })
    return () => {
      cancelled = true
      mounted?.destroy()
      setHost(null)
    }
  }, [basePath, router])

  // Keep the bar's path current after client-side navigation.
  useEffect(() => {
    host?.setPath(window.location.pathname + window.location.search)
  }, [host, pathname])

  return null
}

export {PreviewBarFrame, PreviewLinkErrorFrame} from '../react/frames'
