/**
 * Storefront subscriber for the realtime preview hub: opens a WebSocket first (falling back to
 * long polling where upgrades cannot open, such as Vite dev), resumes from its cursor, and calls
 * `onChange` with changed query keys, pushed results, and remote-query labels.
 *
 * A site on Cloudflare reaches the hub through a service binding, and the browser upgrades the
 * same-origin socket route, with no request before it. A site whose hub is remote (Oxygen,
 * Vercel, Netlify) can't hold the socket: when the same-origin socket fails to open, the browser
 * asks the socket route how to connect (`GET`, `accept: application/json`) and gets URLs on the
 * hub itself, each with a short-lived token. Pass `direct: true` on such sites to ask first.
 */
import type {HubConnectInfo} from '../core/hub-auth'

export const PREVIEW_SOCKET_PATH = '/api/preview/socket'
export const PREVIEW_EVENTS_PATH = '/api/preview/events'

const RETRY_MS = 2_000
/** Keeps the socket open through proxies that close quiet connections. */
const PING_MS = 20_000
/** An upgrade nothing answers (e.g. Vite dev) neither opens nor closes: give up on it. */
const SOCKET_OPEN_TIMEOUT_MS = 1_500
/** Sockets that close before opening this many times in a row fall back to long polling. */
const SOCKET_ATTEMPTS = 2
/** Consecutive long-poll failures before reporting `offline`. */
const POLL_FAILS_BEFORE_OFFLINE = 2

interface EventsMessage {
  cursor: string
  events: {
    keys: string[]
    results?: Record<string, unknown>
    labels?: Record<string, string[]>
  }[]
  reset?: boolean
}

/**
 * Changed query keys, with the new results the hub pushed for some of them and the storefront
 * remote queries (labels) that read each one.
 */
export type PreviewChange = {
  keys: string[]
  results: Record<string, unknown>
  labels: Record<string, string[]>
}

/**
 * How the storefront is following the preview hub:
 * - `connected` — WebSocket open
 * - `polling` — WebSocket unavailable; long-polling instead (degraded)
 * - `offline` — long poll failing; live updates paused while retrying
 */
export type PreviewLiveStatus = 'connected' | 'polling' | 'offline'

export type SubscribePreviewEventsOptions = {
  socketPath?: string
  eventsPath?: string
  /** Sent with the socket and every poll, e.g. a live ticket (`{ticket}`). */
  params?: Record<string, string>
  /** Called when the transport status changes (not on every retry tick). */
  onStatus?: (status: PreviewLiveStatus) => void
  /**
   * The site's hub is remote (`remotePreviewHub`): ask the socket route for direct hub URLs
   * before connecting, rather than after the same-origin socket fails. Leave it off on
   * Cloudflare, where the same-origin socket opens with no request before it.
   */
  direct?: boolean
}

/**
 * Follow the realtime preview hub and call `onChange` with changed query keys and pushed results.
 * When the hub cannot tell what was missed (it restarted or was redeployed), `onChange` is called
 * with no keys (`keys: []`): refresh everything. Returns a function that stops following.
 */
export function subscribePreviewEvents(
  onChange: (change: PreviewChange) => void,
  options?: SubscribePreviewEventsOptions,
): () => void {
  const socketPath = options?.socketPath ?? PREVIEW_SOCKET_PATH
  const eventsPath = options?.eventsPath ?? PREVIEW_EVENTS_PATH
  const onStatus = options?.onStatus
  const params = options?.params ?? {}
  /** `path` with the extra params, and the cursor when there is one. */
  const urlFor = (path: string) => {
    const url = new URL(path, location.href)
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
    if (cursor) url.searchParams.set('after', cursor)
    return url
  }
  const controller = new AbortController()
  let cursor = ''
  let socket: WebSocket | null = null
  let ping: ReturnType<typeof setInterval> | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let wake: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const pending = new Set<string>()
  let results: Record<string, unknown> = {}
  let labels: Record<string, string[]> = {}
  let status: PreviewLiveStatus | null = null
  /**
   * How to reach the hub: `try` the same-origin routes and ask only if the socket fails; ask now
   * (`unknown`); or what asking found: `same-origin` (a service binding) or `direct` (remote).
   */
  let route: 'try' | 'unknown' | 'same-origin' | 'direct' = options?.direct ? 'unknown' : 'try'
  /** The remote hub's URLs; `null` forces a new token (expired, or refused). */
  let direct: HubConnectInfo | null = null

  /** `'stop'` when the site says there is nothing to follow (no hub, or not in preview). */
  const resolveRoute = async (): Promise<'stop' | void> => {
    const fresh = direct !== null && direct.expiresAt - 30_000 > Date.now()
    if (route === 'try' || route === 'same-origin' || (route === 'direct' && fresh)) return
    try {
      const response = await fetch(urlFor(socketPath), {
        headers: {accept: 'application/json'},
        credentials: 'same-origin',
        signal: controller.signal,
      })
      if (response.status === 204 || response.status === 403) return 'stop'
      const type = response.headers.get('content-type') ?? ''
      if (response.ok && type.includes('json')) {
        direct = (await response.json()) as HubConnectInfo
        route = 'direct'
      } else {
        route = 'same-origin'
      }
    } catch {
      // Unknown: a remote hub keeps its last URLs (retried later); otherwise same-origin.
      if (route === 'unknown') route = 'same-origin'
    }
  }

  const setStatus = (next: PreviewLiveStatus) => {
    if (status === next) return
    status = next
    onStatus?.(next)
  }

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      wake = resolve
      retry = setTimeout(() => {
        wake = undefined
        resolve()
      }, ms)
    })

  // Changes that arrive in the same task are handed over together.
  const flush = () => {
    timer = undefined
    const keys = [...pending]
    const change = {keys, results, labels}
    pending.clear()
    results = {}
    labels = {}
    if (keys.length) onChange(change)
  }

  const receive = (data: EventsMessage) => {
    // The first message only gives the cursor; a later reset means events were missed.
    if (data.reset && cursor) onChange({keys: [], results: {}, labels: {}})
    cursor = data.cursor
    for (const event of data.events) {
      for (const key of event.keys) {
        pending.add(key)
        // A later event without a result for the key supersedes an earlier pushed one.
        if (event.results && key in event.results) results[key] = event.results[key]
        else delete results[key]
        if (event.labels?.[key]) labels[key] = event.labels[key]
      }
    }
    if (pending.size && !timer) timer = setTimeout(flush, 0)
  }

  const openSocket = async (failures: number) => {
    if (controller.signal.aborted) return
    if ((await resolveRoute()) === 'stop' || controller.signal.aborted) return
    const viaHub = route === 'direct' && direct !== null
    // The hub's URL carries its own token; the site's params (a live ticket) stay on the site.
    const url = viaHub ? new URL(direct!.socket) : urlFor(socketPath)
    if (viaHub && cursor) url.searchParams.set('after', cursor)
    if (!viaHub) url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    let opened = false
    let timedOut = false
    const ws = new WebSocket(url)
    socket = ws
    const openTimeout = setTimeout(() => {
      timedOut = true
      ws.close()
    }, SOCKET_OPEN_TIMEOUT_MS)

    ws.addEventListener('open', () => {
      clearTimeout(openTimeout)
      opened = true
      setStatus('connected')
      ping = setInterval(() => ws.send('ping'), PING_MS)
    })
    ws.addEventListener('message', (event) => {
      if (typeof event.data !== 'string' || event.data === 'pong') return
      try {
        receive(JSON.parse(event.data) as EventsMessage)
      } catch {
        // Ignore malformed frames.
      }
    })
    ws.addEventListener('close', async () => {
      clearTimeout(openTimeout)
      clearInterval(ping)
      if (socket === ws) socket = null
      if (controller.signal.aborted) return
      if (!opened && route === 'try') {
        // The same-origin socket didn't open: the hub may be remote. Ask once.
        route = 'unknown'
        if ((await resolveRoute()) === 'stop' || controller.signal.aborted) return
        // `resolveRoute` changed `route`; TypeScript still narrows it to 'unknown'.
        if ((route as string) === 'direct') return void openSocket(failures)
      }
      const nextFailures = opened ? 0 : failures + 1
      // A refused direct socket may be an expired token: ask for a new one before retrying.
      if (!opened && route === 'direct') direct = null
      // An unanswered upgrade (Vite dev) won't answer a retry either: fall back to long polling right away.
      if (timedOut || nextFailures >= SOCKET_ATTEMPTS) {
        void poll()
      } else {
        void sleep(RETRY_MS).then(() => openSocket(nextFailures))
      }
    })
  }

  const poll = async () => {
    let fails = 0
    // Entering poll means the socket path failed; surface degraded once before the first request.
    setStatus('polling')
    while (!controller.signal.aborted) {
      try {
        if ((await resolveRoute()) === 'stop') return
        const hubEvents = route === 'direct' ? direct?.events : undefined
        const url = hubEvents ? new URL(hubEvents) : urlFor(eventsPath)
        if (hubEvents && cursor) url.searchParams.set('after', cursor)
        const response = await fetch(url, {
          credentials: hubEvents ? 'omit' : 'same-origin',
          signal: controller.signal,
        })
        // 204: no hub for this perspective (e.g. Published); 403: not in preview mode. Stop.
        if (response.status === 204 || response.status === 403) return
        // The hub refused the token (expired): ask the site for a new one.
        if (response.status === 401 && hubEvents) direct = null
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        fails = 0
        setStatus('polling')
        receive((await response.json()) as EventsMessage)
      } catch {
        if (controller.signal.aborted) return
        fails += 1
        if (fails >= POLL_FAILS_BEFORE_OFFLINE) setStatus('offline')
        await sleep(RETRY_MS)
      }
    }
  }

  void openSocket(0)

  return () => {
    controller.abort()
    clearInterval(ping)
    clearTimeout(retry)
    clearTimeout(timer)
    wake?.()
    wake = undefined
    socket?.close()
  }
}
