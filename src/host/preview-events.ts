/**
 * Storefront subscriber for the realtime preview hub: opens a WebSocket first (falling back to
 * long polling where upgrades cannot open, such as Vite dev), resumes from its cursor, and calls
 * `onChange` with changed query keys, pushed results, and remote-query labels.
 */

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

  const openSocket = (failures: number) => {
    if (controller.signal.aborted) return
    const url = urlFor(socketPath)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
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
    ws.addEventListener('close', () => {
      clearTimeout(openTimeout)
      clearInterval(ping)
      if (socket === ws) socket = null
      if (controller.signal.aborted) return
      const nextFailures = opened ? 0 : failures + 1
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
        const response = await fetch(urlFor(eventsPath), {
          credentials: 'same-origin',
          signal: controller.signal,
        })
        // 204: no hub for this perspective (e.g. Published); 403: not in preview mode. Stop.
        if (response.status === 204 || response.status === 403) return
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

  openSocket(0)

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
