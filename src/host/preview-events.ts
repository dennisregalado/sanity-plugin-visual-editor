/**
 * Storefront subscriber for the realtime preview hub: opens a WebSocket first (falling back to
 * long polling where upgrades cannot open, such as Vite dev), resumes from its cursor, and calls
 * `onChange` with changed query keys, pushed results, and remote-query labels.
 *
 * Long polling is a stopgap, not a destination: while it runs, the socket is retried in the
 * background (with a longer open timeout and backoff), and polling stops once one opens. Both
 * resume from the same cursor, so switching neither repeats nor loses events.
 */

export const PREVIEW_SOCKET_PATH = '/api/preview/socket'
export const PREVIEW_EVENTS_PATH = '/api/preview/events'

/**
 * First delay before retrying a socket; each retry doubles it up to {@link RETRY_MAX_MS}. Every
 * delay is jittered down by up to half, so tabs whose sockets the hub closed together (a deploy)
 * don't come back together.
 */
const SOCKET_RETRY_MS = 500
/** First delay before retrying a failed long poll (doubling, jittered, as above). */
const POLL_RETRY_MS = 2_000
/**
 * First delay before retrying a long poll refused with `403` (not in preview mode, or an expired
 * ticket): slow, but not never, since a refreshed page hands out a new ticket.
 */
const FORBIDDEN_RETRY_MS = 10_000
const RETRY_MAX_MS = 60_000
/** Keeps the socket open through proxies that close quiet connections. */
const PING_MS = 20_000
/**
 * The hub answers every `ping` with `pong`. A socket with no frame at all this long after a ping
 * is half-open (the laptop slept, the network changed) and may not report its close for
 * minutes: give up on it and reconnect.
 */
const PONG_TIMEOUT_MS = 10_000
/** An upgrade nothing answers (e.g. Vite dev) neither opens nor closes: give up on it. */
const SOCKET_OPEN_TIMEOUT_MS = 1_500
/**
 * Socket attempts made while long polling may take longer to open (a cold hub, a slow network):
 * the poll carries the updates meanwhile.
 */
const BACKGROUND_OPEN_TIMEOUT_MS = 10_000
/** Sockets that close before opening this many times in a row fall back to long polling. */
const SOCKET_ATTEMPTS = 2
/** A socket open this long has proven itself: retry delays start over. */
const HEALTHY_MS = 30_000
/** Consecutive long-poll failures before reporting `offline`. */
const POLL_FAILS_BEFORE_OFFLINE = 2
/**
 * Hidden this long (a background tab, or the Visual Editor tool kept mounted behind another Studio
 * tool), the page lets its connection go; shown again, it reconnects from its cursor.
 */
export const HIDDEN_PAUSE_MS = 60_000

interface EventsMessage {
  cursor: string
  events: {
    keys: string[]
    results?: Record<string, unknown>
    labels?: Record<string, string[]>
  }[]
  reset?: boolean
  /** The hub's notice while it lasts (`refetch-only`: unsaved edits show only once saved). */
  notice?: string
}

/** Notices already reported by this page: each once. */
const noticed = new Set<string>()

function reportNotice(notice: string) {
  if (noticed.has(notice)) return
  noticed.add(notice)
  if (notice === 'refetch-only') {
    console.warn(
      'Visual Editor: the preview hub runs refetch-only. The dataset is over its ' +
        'PREVIEW_HUB_MIRROR_MAX_BYTES, so unsaved Studio edits show only once saved. See the ' +
        "hub's logs and `/api/preview/hub/stats`, and the README's preview hub settings.",
    )
  } else {
    console.warn(`Visual Editor: the preview hub reports ${notice}`)
  }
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
  /**
   * Sent with the socket and every poll, e.g. a live ticket (`{ticket}`). A function is read at
   * every connect and poll, so a ticket the page renewed is the one sent.
   */
  params?: Record<string, string> | (() => Record<string, string>)
  /** Called when the transport status changes (not on every retry tick). */
  onStatus?: (status: PreviewLiveStatus) => void
  /**
   * How long the page may stay hidden before it lets its connection go (no socket, no poll). Shown
   * again, it reconnects from its cursor, so the changes made meanwhile still arrive (or, if the
   * hub can no longer tell, everything refreshes). `false` keeps following while hidden. Default
   * {@link HIDDEN_PAUSE_MS}.
   */
  pauseWhenHidden?: number | false
  /**
   * Hidden in a way the page can't see itself: `document.visibilityState` stays `visible` in a
   * frame the Studio keeps mounted but hidden. `connectVisualEditor` passes the Visual Editor
   * tool's `visibility` messages here.
   */
  hidden?: PreviewHiddenSignal
}

/** Whether the page is hidden by its embedder, and a way to hear when that changes. */
export type PreviewHiddenSignal = {
  hidden(): boolean
  /** Calls `listener` on every change; returns a function that stops. */
  subscribe(listener: () => void): () => void
}

/** A {@link PreviewHiddenSignal} that `set` changes (from the tool's `visibility` messages). */
export function createHiddenSignal(): PreviewHiddenSignal & {set(hidden: boolean): void} {
  let value = false
  const listeners = new Set<() => void>()
  return {
    hidden: () => value,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    set(hidden) {
      if (hidden === value) return
      value = hidden
      for (const listener of listeners) listener()
    },
  }
}

/** `base` doubled `attempt` times, capped, then jittered down by up to half. */
function backoff(attempt: number, base: number) {
  return Math.min(RETRY_MAX_MS, base * 2 ** attempt) * (0.5 + Math.random() / 2)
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
  const params = () => {
    const value = options?.params
    return (typeof value === 'function' ? value() : value) ?? {}
  }
  /** `path` with the extra params, and the cursor when there is one. */
  const urlFor = (path: string) => {
    const url = new URL(path, location.href)
    for (const [key, value] of Object.entries(params())) url.searchParams.set(key, value)
    if (cursor) url.searchParams.set('after', cursor)
    return url
  }
  let stopped = false
  /** Hidden long enough that the connection was let go (see `pauseWhenHidden`). */
  let paused = false
  let pauseTimer: ReturnType<typeof setTimeout> | undefined
  const pauseAfter = options?.pauseWhenHidden ?? HIDDEN_PAUSE_MS
  let cursor = ''
  /** The socket being opened or open; `null` between attempts. */
  let socket: WebSocket | null = null
  /** Stops using the current socket (see `connect`). */
  let endSocket: (() => void) | undefined
  /** Pings the open socket now, to find out whether it is still alive. */
  let probe: (() => void) | undefined
  /** Socket attempts in a row that did not stay healthy: the retry backoff. */
  let attempts = 0
  /** Socket attempts in a row that closed before opening. */
  let failedOpens = 0
  let retrySocket: ReturnType<typeof setTimeout> | undefined
  /** The running long poll, if any. */
  let polling: AbortController | null = null
  let retryPoll: ReturnType<typeof setTimeout> | undefined
  let wakePoll: (() => void) | undefined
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
    if (data.notice) reportNotice(data.notice)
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

  /**
   * Open a socket now. While long polling, this is a background attempt, and polling stops once it
   * opens.
   */
  const connect = () => {
    clearTimeout(retrySocket)
    retrySocket = undefined
    if (stopped || paused || socket) return
    const background = polling !== null
    const after = cursor
    const url = urlFor(socketPath)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    let opened = false
    let ended = false
    let ping: ReturnType<typeof setInterval> | undefined
    let watchdog: ReturnType<typeof setTimeout> | undefined
    let healthy: ReturnType<typeof setTimeout> | undefined
    const ws = new WebSocket(url)
    socket = ws
    const openTimeout = setTimeout(
      () => end('timeout'),
      background ? BACKGROUND_OPEN_TIMEOUT_MS : SOCKET_OPEN_TIMEOUT_MS,
    )

    /**
     * Stop using this socket, once: when it closes, times out opening, goes quiet, or must reopen
     * from a newer cursor. A dead socket may take minutes to fire `close`, so nothing waits for it.
     */
    const end = (reason: 'closed' | 'timeout' | 'reopen' | 'stop') => {
      if (ended) return
      ended = true
      clearTimeout(openTimeout)
      clearInterval(ping)
      clearTimeout(watchdog)
      clearTimeout(healthy)
      if (socket === ws) socket = null
      if (endSocket === stop) endSocket = undefined
      if (probe === beat) probe = undefined
      ws.close()
      if (stopped || reason === 'stop') return
      if (reason === 'reopen') connect()
      else dropped(opened, reason === 'timeout')
    }
    const stop = () => end('stop')
    endSocket = stop

    const beat = () => {
      try {
        ws.send('ping')
      } catch {
        // Not open after all; `close` follows.
      }
      watchdog ??= setTimeout(() => end('closed'), PONG_TIMEOUT_MS)
    }

    ws.addEventListener('open', () => {
      if (ended) return
      clearTimeout(openTimeout)
      failedOpens = 0
      if (polling) {
        stopPolling()
        // The poll moved the cursor while this socket opened, so its first message would repeat
        // those events: reopen from the cursor now held (with the poll stopped, it stays put).
        if (cursor !== after) {
          end('reopen')
          return
        }
      }
      opened = true
      setStatus('connected')
      healthy = setTimeout(() => (attempts = 0), HEALTHY_MS)
      ping = setInterval(beat, PING_MS)
      probe = beat
    })
    ws.addEventListener('message', (event) => {
      if (ended) return
      // Any frame shows the socket is alive.
      clearTimeout(watchdog)
      watchdog = undefined
      if (typeof event.data !== 'string' || event.data === 'pong') return
      try {
        receive(JSON.parse(event.data) as EventsMessage)
      } catch {
        // Ignore malformed frames.
      }
    })
    ws.addEventListener('close', () => end('closed'))
  }

  /**
   * A socket closed (or was given up on). Reconnect with backoff; poll meanwhile unless the
   * socket is likely back within moments, as after the hub closes an old socket or redeploys.
   */
  const dropped = (opened: boolean, timedOut: boolean) => {
    attempts += 1
    if (!opened) failedOpens += 1
    const delay = backoff(attempts - 1, SOCKET_RETRY_MS)
    // An unanswered upgrade (Vite dev) won't answer a quick retry either: poll right away.
    if (
      !polling &&
      (timedOut || failedOpens >= SOCKET_ATTEMPTS || delay > SOCKET_OPEN_TIMEOUT_MS)
    ) {
      void poll()
    }
    retrySocket = setTimeout(connect, delay)
  }

  const stopPolling = () => {
    polling?.abort()
    polling = null
    clearTimeout(retryPoll)
    wakePoll?.()
  }

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(retryPoll)
        wakePoll = undefined
        resolve()
      }
      wakePoll = done
      retryPoll = setTimeout(done, ms)
    })

  const poll = async () => {
    const run = new AbortController()
    polling = run
    let fails = 0
    // Entering poll means the socket path failed; surface degraded once before the first request.
    setStatus('polling')
    while (!run.signal.aborted) {
      let forbidden = false
      try {
        const response = await fetch(urlFor(eventsPath), {
          credentials: 'same-origin',
          signal: run.signal,
        })
        // 204: no hub for this perspective (e.g. Published): nothing to follow. Stop.
        if (response.status === 204) {
          if (!run.signal.aborted) shutdown()
          return
        }
        // 403: not in preview mode, or the ticket expired. Retry slowly, with the params read
        // again: a refreshed page hands out a new ticket.
        forbidden = response.status === 403
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const data = (await response.json()) as EventsMessage
        // A socket opened meanwhile and resumes from the cursor this poll leaves alone.
        if (run.signal.aborted) return
        fails = 0
        setStatus('polling')
        receive(data)
      } catch {
        if (run.signal.aborted) return
        fails += 1
        if (fails >= POLL_FAILS_BEFORE_OFFLINE) setStatus('offline')
        await sleep(backoff(fails - 1, forbidden ? FORBIDDEN_RETRY_MS : POLL_RETRY_MS))
      }
    }
  }

  /**
   * The network is back, the tab is visible again, or the page came back from the back/forward
   * cache: check the open socket, or retry now instead of waiting out a timer.
   */
  const wakeUp = () => {
    if (stopped || paused) return
    if (probe) probe()
    else if (!socket) {
      attempts = 0
      connect()
    }
    wakePoll?.()
  }
  const isHidden = () =>
    (typeof document !== 'undefined' && document.visibilityState === 'hidden') ||
    options?.hidden?.hidden() === true

  /** Let the connection go: the socket closes and polling stops, keeping the cursor. */
  const pause = () => {
    pauseTimer = undefined
    if (stopped || paused) return
    paused = true
    clearTimeout(retrySocket)
    retrySocket = undefined
    stopPolling()
    endSocket?.()
  }

  /** Hidden: let the connection go after `pauseAfter`. Shown: take it up again at once. */
  const followVisibility = () => {
    if (stopped || pauseAfter === false) return
    if (isHidden()) {
      if (!paused) pauseTimer ??= setTimeout(pause, pauseAfter)
      return
    }
    clearTimeout(pauseTimer)
    pauseTimer = undefined
    if (!paused) return
    paused = false
    // A fresh start: the delays of the connection before the pause don't carry over.
    attempts = 0
    failedOpens = 0
    connect()
  }

  const onVisibility = () => {
    followVisibility()
    if (document.visibilityState === 'visible') wakeUp()
  }
  const stopHidden = options?.hidden?.subscribe(() => {
    followVisibility()
    if (!isHidden()) wakeUp()
  })
  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) wakeUp()
  }

  const shutdown = () => {
    stopped = true
    clearTimeout(retrySocket)
    clearTimeout(timer)
    clearTimeout(pauseTimer)
    stopHidden?.()
    stopPolling()
    endSocket?.()
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', wakeUp)
      window.removeEventListener('pageshow', onPageShow)
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('online', wakeUp)
    window.addEventListener('pageshow', onPageShow)
  }
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
  connect()
  followVisibility()

  return shutdown
}
