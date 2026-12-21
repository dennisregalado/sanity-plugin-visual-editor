import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest'
import {
  createHiddenSignal,
  HIDDEN_PAUSE_MS,
  subscribePreviewEvents,
  type PreviewLiveStatus,
} from '../src/host/preview-events'

class FakeWebSocket {
  static OPEN = 1
  static instances: FakeWebSocket[] = []
  /** Like a half-open socket in a browser: `close()` fires no `close` event. */
  static silentClose = false
  readyState = 0
  url: string
  sent: string[] = []
  closed = false
  #listeners = new Map<string, Set<(event?: {data?: string}) => void>>()

  constructor(url: URL | string) {
    this.url = String(url)
    FakeWebSocket.instances.push(this)
  }

  addEventListener(type: string, listener: (event?: {data?: string}) => void) {
    const set = this.#listeners.get(type) ?? new Set()
    set.add(listener)
    this.#listeners.set(type, set)
  }

  send(data: string) {
    this.sent.push(data)
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.readyState = 3
    if (!FakeWebSocket.silentClose) this.#emit('close')
  }

  open() {
    this.readyState = FakeWebSocket.OPEN
    this.#emit('open')
  }

  message(data: unknown) {
    this.#emit('message', {data: typeof data === 'string' ? data : JSON.stringify(data)})
  }

  /** The server (or the network) closed the socket. */
  serverClose() {
    this.closed = true
    this.readyState = 3
    this.#emit('close')
  }

  #emit(type: string, event: {data?: string} = {}) {
    for (const listener of this.#listeners.get(type) ?? []) listener(event)
  }
}

const sockets = () => FakeWebSocket.instances
const lastSocket = () => FakeWebSocket.instances.at(-1)!

type Poll = {url: string; signal: AbortSignal; respond: (status: number, body?: unknown) => void}

/** `fetch` whose long polls wait until the test answers them (or they are aborted). */
function installFetch() {
  const polls: Poll[] = []
  globalThis.fetch = vi.fn((url: URL | string, init?: RequestInit) => {
    return new Promise<Response>((resolve, reject) => {
      const signal = init!.signal!
      signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      polls.push({
        url: String(url),
        signal,
        respond: (status, body) =>
          resolve({
            ok: status >= 200 && status < 300,
            status,
            json: async () => body,
          } as Response),
      })
    })
  }) as typeof fetch
  return polls
}

const originalWebSocket = globalThis.WebSocket
const originalFetch = globalThis.fetch
const originalLocation = globalThis.location

beforeEach(() => {
  vi.useFakeTimers()
  // The longest delay of every jittered backoff, so the tests can step to it.
  vi.spyOn(Math, 'random').mockReturnValue(0.999999)
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: {href: 'http://localhost:5173/'},
  })
  globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', Object.assign(new EventTarget(), {visibilityState: 'visible'}))
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  FakeWebSocket.instances = []
  FakeWebSocket.silentClose = false
  globalThis.WebSocket = originalWebSocket
  globalThis.fetch = originalFetch
  Object.defineProperty(globalThis, 'location', {configurable: true, value: originalLocation})
})

function subscribe(options: Parameters<typeof subscribePreviewEvents>[1] = {}) {
  const statuses: PreviewLiveStatus[] = []
  const changes: string[][] = []
  const stop = subscribePreviewEvents((change) => changes.push(change.keys), {
    onStatus: (status) => statuses.push(status),
    ...options,
  })
  return {statuses, changes, stop}
}

describe('subscribePreviewEvents: polling is a stopgap', () => {
  test('a slow open falls back to polling at once, and polling stops when a later socket opens', async () => {
    const polls = installFetch()
    const {statuses, stop} = subscribe()
    expect(sockets()).toHaveLength(1)

    // Nothing answers the upgrade within 1.5 s: poll meanwhile, with no gap.
    await vi.advanceTimersByTimeAsync(1_500)
    expect(statuses).toEqual(['polling'])
    expect(polls).toHaveLength(1)
    expect(sockets()[0]!.closed).toBe(true)

    // The socket is tried again in the background (after up to 0.5 s), with a longer timeout.
    await vi.advanceTimersByTimeAsync(500)
    expect(sockets()).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(sockets()[1]!.closed).toBe(false)

    sockets()[1]!.open()
    expect(statuses).toEqual(['polling', 'connected'])
    expect(polls[0]!.signal.aborted).toBe(true)
    // No more polls start.
    await vi.advanceTimersByTimeAsync(15_000)
    expect(polls).toHaveLength(1)
    stop()
  })

  test('two refused opens fall back to polling; background attempts back off and keep going', async () => {
    const polls = installFetch()
    const {statuses, stop} = subscribe()
    sockets()[0]!.serverClose()
    await vi.advanceTimersByTimeAsync(500)
    expect(sockets()).toHaveLength(2)
    sockets()[1]!.serverClose()
    expect(statuses).toEqual(['polling'])
    expect(polls).toHaveLength(1)

    // Delays double: 1 s, 2 s, 4 s, … up to a minute.
    const delays: number[] = []
    for (let i = 0; i < 9; i++) {
      const count = sockets().length
      let waited = 0
      while (sockets().length === count) {
        await vi.advanceTimersByTimeAsync(250)
        waited += 250
      }
      delays.push(waited)
      lastSocket().serverClose()
    }
    expect(delays).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000])
    expect(statuses).toEqual(['polling'])
    stop()
  })

  test('switching from polling to the socket neither repeats nor loses events', async () => {
    const polls = installFetch()
    const {changes, stop} = subscribe()
    sockets()[0]!.message({cursor: 'e:1', events: []})
    sockets()[0]!.serverClose()
    await vi.advanceTimersByTimeAsync(500)
    sockets()[1]!.serverClose()
    expect(polls).toHaveLength(1)
    expect(polls[0]!.url).toContain('after=e%3A1')

    // A background attempt starts from e:1 …
    await vi.advanceTimersByTimeAsync(1_000)
    const attempt = lastSocket()
    expect(attempt.url).toContain('after=e%3A1')
    // … the poll then delivers e:2 …
    polls[0]!.respond(200, {cursor: 'e:2', events: [{keys: ['a']}]})
    await vi.advanceTimersByTimeAsync(0)
    expect(changes).toEqual([['a']])

    // … so when the attempt opens, it would repeat e:2: it reopens from e:2 instead.
    attempt.open()
    expect(attempt.closed).toBe(true)
    const reopened = lastSocket()
    expect(reopened).not.toBe(attempt)
    expect(reopened.url).toContain('after=e%3A2')
    reopened.open()
    reopened.message({cursor: 'e:3', events: [{keys: ['b']}]})
    await vi.advanceTimersByTimeAsync(0)
    expect(changes).toEqual([['a'], ['b']])
    // The poll that was waiting when the socket opened is dropped, even if it answers.
    expect(polls.at(-1)!.signal.aborted).toBe(true)
    polls.at(-1)!.respond(200, {cursor: 'e:3', events: [{keys: ['b']}]})
    await vi.advanceTimersByTimeAsync(0)
    expect(changes).toEqual([['a'], ['b']])
    stop()
  })
})

describe('subscribePreviewEvents: a socket that stops answering', () => {
  test('no frame after a ping: give up on it (without waiting for close) and reconnect', async () => {
    installFetch()
    FakeWebSocket.silentClose = true
    const {statuses, stop} = subscribe()
    sockets()[0]!.open()
    sockets()[0]!.message({cursor: 'e:5', events: []})

    await vi.advanceTimersByTimeAsync(20_000)
    expect(sockets()[0]!.sent).toEqual(['ping'])
    await vi.advanceTimersByTimeAsync(9_999)
    expect(sockets()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(sockets()[0]!.closed).toBe(true)

    // Reconnects from the cursor; reopening within moments changes no status.
    await vi.advanceTimersByTimeAsync(500)
    expect(sockets()).toHaveLength(2)
    expect(sockets()[1]!.url).toContain('after=e%3A5')
    sockets()[1]!.open()
    expect(statuses).toEqual(['connected'])
    stop()
  })

  test('a pong keeps the socket', async () => {
    installFetch()
    const {stop} = subscribe()
    sockets()[0]!.open()
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(20_000)
      sockets()[0]!.message('pong')
    }
    expect(sockets()).toHaveLength(1)
    expect(sockets()[0]!.sent).toHaveLength(5)
    stop()
  })

  test('the hub closing a socket (maximum age, deploy) reconnects by cursor with no status change', async () => {
    const polls = installFetch()
    const {statuses, changes, stop} = subscribe()
    sockets()[0]!.open()
    sockets()[0]!.message({cursor: 'e:1', events: []})
    await vi.advanceTimersByTimeAsync(15_000)
    sockets()[0]!.serverClose()

    await vi.advanceTimersByTimeAsync(500)
    expect(sockets()[1]!.url).toContain('after=e%3A1')
    sockets()[1]!.open()
    sockets()[1]!.message({cursor: 'e:2', events: [{keys: ['missed']}]})
    await vi.advanceTimersByTimeAsync(0)
    expect(changes).toEqual([['missed']])
    expect(statuses).toEqual(['connected'])
    expect(polls).toHaveLength(0)
    stop()
  })

  test('a reconnect that fails falls back to polling quickly', async () => {
    const polls = installFetch()
    const {statuses, stop} = subscribe()
    sockets()[0]!.open()
    await vi.advanceTimersByTimeAsync(15_000)
    sockets()[0]!.serverClose()
    await vi.advanceTimersByTimeAsync(500)
    // The reconnect hangs: polling within its 1.5 s open timeout.
    await vi.advanceTimersByTimeAsync(1_500)
    expect(statuses).toEqual(['connected', 'polling'])
    expect(polls).toHaveLength(1)
    stop()
  })

  test('backoff starts over once a socket has stayed open for a while', async () => {
    installFetch()
    const {stop} = subscribe()
    // Sockets that open and drop at once back off …
    for (let i = 0; i < 3; i++) {
      lastSocket().open()
      lastSocket().serverClose()
      await vi.advanceTimersByTimeAsync(4_000)
    }
    const flapping = sockets().length
    lastSocket().open()
    lastSocket().serverClose()
    await vi.advanceTimersByTimeAsync(4_000)
    expect(sockets()).toHaveLength(flapping)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(sockets()).toHaveLength(flapping + 1)

    // … one that stays open 30 s resets it: the next reconnect is within 0.5 s.
    lastSocket().open()
    await vi.advanceTimersByTimeAsync(30_000)
    lastSocket().message('pong')
    lastSocket().serverClose()
    const count = sockets().length
    await vi.advanceTimersByTimeAsync(500)
    expect(sockets()).toHaveLength(count + 1)
    stop()
  })
})

describe('subscribePreviewEvents: wake-ups', () => {
  /** Fail sockets until the next attempt is a long way off. */
  async function backOff() {
    for (let i = 0; i < 6; i++) {
      lastSocket().serverClose()
      const count = sockets().length
      while (sockets().length === count) await vi.advanceTimersByTimeAsync(250)
    }
    lastSocket().serverClose()
  }

  test('online retries the socket now', async () => {
    installFetch()
    const {stop} = subscribe()
    await backOff()
    const count = sockets().length
    window.dispatchEvent(new Event('online'))
    expect(sockets()).toHaveLength(count + 1)
    stop()
  })

  test('becoming visible retries the socket now; hidden does not', async () => {
    installFetch()
    const {stop} = subscribe()
    await backOff()
    const count = sockets().length
    Object.assign(document, {visibilityState: 'hidden'})
    document.dispatchEvent(new Event('visibilitychange'))
    expect(sockets()).toHaveLength(count)
    Object.assign(document, {visibilityState: 'visible'})
    document.dispatchEvent(new Event('visibilitychange'))
    expect(sockets()).toHaveLength(count + 1)
    stop()
  })

  test('back from the back/forward cache: an open socket is checked with a ping', async () => {
    installFetch()
    FakeWebSocket.silentClose = true
    const {stop} = subscribe()
    sockets()[0]!.open()
    window.dispatchEvent(Object.assign(new Event('pageshow'), {persisted: true}))
    expect(sockets()[0]!.sent).toEqual(['ping'])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(sockets()[0]!.closed).toBe(true)
    await vi.advanceTimersByTimeAsync(500)
    expect(sockets()).toHaveLength(2)
    stop()
  })

  test('online retries a failed poll now', async () => {
    const polls = installFetch()
    const {stop} = subscribe()
    await vi.advanceTimersByTimeAsync(1_500)
    expect(polls).toHaveLength(1)
    polls[0]!.respond(500)
    await vi.advanceTimersByTimeAsync(0)
    expect(polls).toHaveLength(1)
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(0)
    expect(polls).toHaveLength(2)
    stop()
  })

  test('stop removes the listeners', async () => {
    installFetch()
    const {stop} = subscribe()
    stop()
    window.dispatchEvent(new Event('online'))
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(120_000)
    expect(sockets()).toHaveLength(1)
  })
})

describe('subscribePreviewEvents: credentials', () => {
  test('params given as a function are read at every connect and poll', async () => {
    const polls = installFetch()
    let ticket = 'drafts.1.a'
    const {stop} = subscribe({params: () => ({ticket})})
    expect(sockets()[0]!.url).toContain('ticket=drafts.1.a')
    ticket = 'drafts.2.b'
    sockets()[0]!.serverClose()
    await vi.advanceTimersByTimeAsync(500)
    expect(sockets()[1]!.url).toContain('ticket=drafts.2.b')
    ticket = 'drafts.3.c'
    sockets()[1]!.serverClose()
    expect(polls[0]!.url).toContain('ticket=drafts.3.c')
    stop()
  })

  test('a 403 poll retries slowly with the params read again, and reports offline meanwhile', async () => {
    const polls = installFetch()
    let ticket = 'drafts.1.expired'
    const {statuses, stop} = subscribe({params: () => ({ticket})})
    await vi.advanceTimersByTimeAsync(1_500)
    polls[0]!.respond(403)
    await vi.advanceTimersByTimeAsync(9_000)
    expect(polls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(polls).toHaveLength(2)
    polls[1]!.respond(403)
    await vi.advanceTimersByTimeAsync(0)
    expect(statuses).toEqual(['polling', 'offline'])

    // The page renders a new ticket; the next retry sends it.
    ticket = 'drafts.2.fresh'
    await vi.advanceTimersByTimeAsync(20_000)
    expect(polls[2]!.url).toContain('ticket=drafts.2.fresh')
    polls[2]!.respond(200, {cursor: 'e:1', events: []})
    await vi.advanceTimersByTimeAsync(0)
    expect(statuses).toEqual(['polling', 'offline', 'polling'])
    stop()
  })

  test('a 204 poll (no hub for this perspective) stops everything', async () => {
    const polls = installFetch()
    const {statuses, stop} = subscribe()
    await vi.advanceTimersByTimeAsync(1_500)
    const count = sockets().length
    polls[0]!.respond(204)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    window.dispatchEvent(new Event('online'))
    expect(polls).toHaveLength(1)
    expect(sockets()).toHaveLength(count)
    expect(sockets().every((socket) => socket.closed)).toBe(true)
    expect(statuses).toEqual(['polling'])
    stop()
  })
})

/** The hub answers every ping, so only a pause can close the socket. */
function answerPings(socket: FakeWebSocket) {
  socket.send = (data: string) => {
    socket.sent.push(data)
    if (data === 'ping') queueMicrotask(() => socket.message('pong'))
  }
}

describe('subscribePreviewEvents: hidden pages let the connection go', () => {
  const hide = () => {
    Object.assign(document, {visibilityState: 'hidden'})
    document.dispatchEvent(new Event('visibilitychange'))
  }
  const show = () => {
    Object.assign(document, {visibilityState: 'visible'})
    document.dispatchEvent(new Event('visibilitychange'))
  }

  test('hidden a minute, the socket closes and stays closed; shown, it reconnects from its cursor', async () => {
    installFetch()
    const {changes, stop} = subscribe()
    sockets()[0]!.open()
    answerPings(sockets()[0]!)
    sockets()[0]!.message({cursor: 'c1', events: []})
    hide()
    await vi.advanceTimersByTimeAsync(HIDDEN_PAUSE_MS - 1)
    expect(sockets()[0]!.closed).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(sockets()[0]!.closed).toBe(true)
    // Nothing reconnects or polls while hidden.
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(sockets()).toHaveLength(1)
    expect(vi.mocked(fetch)).not.toHaveBeenCalled()

    show()
    expect(sockets()).toHaveLength(2)
    expect(new URL(lastSocket().url).searchParams.get('after')).toBe('c1')
    // The changes made meanwhile arrive on the new socket.
    lastSocket().open()
    lastSocket().message({cursor: 'c2', events: [{keys: ['k1']}]})
    await vi.advanceTimersByTimeAsync(0)
    expect(changes).toEqual([['k1']])
    stop()
  })

  test('shown again within the minute, the socket stays', async () => {
    installFetch()
    const {stop} = subscribe()
    sockets()[0]!.open()
    answerPings(sockets()[0]!)
    hide()
    await vi.advanceTimersByTimeAsync(HIDDEN_PAUSE_MS / 2)
    show()
    await vi.advanceTimersByTimeAsync(HIDDEN_PAUSE_MS)
    expect(sockets()).toHaveLength(1)
    expect(sockets()[0]!.closed).toBe(false)
    stop()
  })

  test('a pause while polling stops the poll and the socket retries', async () => {
    const polls = installFetch()
    const {stop} = subscribe()
    await vi.advanceTimersByTimeAsync(1_500)
    expect(polls).toHaveLength(1)
    hide()
    await vi.advanceTimersByTimeAsync(HIDDEN_PAUSE_MS)
    expect(polls.every((poll) => poll.signal.aborted)).toBe(true)
    const count = sockets().length
    const pollCount = polls.length
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(sockets()).toHaveLength(count)
    expect(polls).toHaveLength(pollCount)
    stop()
  })

  test('pauseWhenHidden: false keeps following', async () => {
    installFetch()
    const {stop} = subscribe({pauseWhenHidden: false})
    sockets()[0]!.open()
    answerPings(sockets()[0]!)
    hide()
    await vi.advanceTimersByTimeAsync(5 * HIDDEN_PAUSE_MS)
    expect(sockets()[0]!.closed).toBe(false)
    stop()
  })

  test('the embedder hiding a page that is itself visible (a kept Visual Editor tool) pauses it too', async () => {
    installFetch()
    const hidden = createHiddenSignal()
    const {stop} = subscribe({hidden})
    sockets()[0]!.open()
    answerPings(sockets()[0]!)
    sockets()[0]!.message({cursor: 'c1', events: []})
    hidden.set(true)
    await vi.advanceTimersByTimeAsync(HIDDEN_PAUSE_MS)
    expect(sockets()[0]!.closed).toBe(true)
    hidden.set(false)
    expect(sockets()).toHaveLength(2)
    expect(new URL(lastSocket().url).searchParams.get('after')).toBe('c1')
    stop()
  })

  test('stop clears a pending pause and the embedder listener', async () => {
    installFetch()
    const hidden = createHiddenSignal()
    const {stop} = subscribe({hidden})
    sockets()[0]!.open()
    hidden.set(true)
    stop()
    await vi.advanceTimersByTimeAsync(HIDDEN_PAUSE_MS)
    hidden.set(false)
    expect(sockets()).toHaveLength(1)
  })
})
