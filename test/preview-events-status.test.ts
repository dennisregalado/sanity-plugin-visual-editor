import {afterEach, describe, expect, test, vi} from 'vitest'
import {subscribePreviewEvents, type PreviewLiveStatus} from '../src/host/preview-events'

class FakeWebSocket {
  static OPEN = 1
  static instances: FakeWebSocket[] = []
  readyState = 0
  url: string
  #listeners = new Map<string, Set<(event?: {data?: string}) => void>>()

  constructor(url: string) {
    this.url = url
    FakeWebSocket.instances.push(this)
  }

  addEventListener(type: string, listener: (event?: {data?: string}) => void) {
    const set = this.#listeners.get(type) ?? new Set()
    set.add(listener)
    this.#listeners.set(type, set)
  }

  send() {}

  close() {
    this.readyState = 3
    this.#emit('close')
  }

  open() {
    this.readyState = FakeWebSocket.OPEN
    this.#emit('open')
  }

  #emit(type: string, event: {data?: string} = {}) {
    for (const listener of this.#listeners.get(type) ?? []) listener(event)
  }
}

describe('subscribePreviewEvents status', () => {
  const originalWebSocket = globalThis.WebSocket
  const originalFetch = globalThis.fetch
  const originalLocation = globalThis.location

  afterEach(() => {
    vi.useRealTimers()
    FakeWebSocket.instances = []
    globalThis.WebSocket = originalWebSocket
    globalThis.fetch = originalFetch
    Object.defineProperty(globalThis, 'location', {
      configurable: true,
      value: originalLocation,
    })
  })

  function installSocket() {
    Object.defineProperty(globalThis, 'location', {
      configurable: true,
      value: {href: 'http://localhost:5173/'},
    })
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket
  }

  const isProbe = (init?: RequestInit) =>
    new Headers(init?.headers).get('accept') === 'application/json'

  /** A service-binding site: the connect probe answers 426, polls go to `poll`. */
  function siteFetch(poll: (url: string, init?: RequestInit) => Promise<Response>) {
    return vi.fn((url: string | URL, init?: RequestInit) =>
      isProbe(init)
        ? Promise.resolve(new Response('Expected a WebSocket', {status: 426}))
        : poll(String(url), init),
    ) as unknown as typeof fetch
  }

  /** Fail the WebSocket path twice so subscribePreviewEvents falls back to long polling. */
  async function fallBackToPolling() {
    await vi.advanceTimersByTimeAsync(0)
    FakeWebSocket.instances[0]!.close()
    await vi.advanceTimersByTimeAsync(2_000)
    FakeWebSocket.instances[1]!.close()
    await Promise.resolve()
  }

  test('reports connected when the socket opens', async () => {
    installSocket()
    globalThis.fetch = siteFetch(() => Promise.reject(new Error('no poll expected')))
    const statuses: PreviewLiveStatus[] = []
    const stop = subscribePreviewEvents(() => {}, {onStatus: (status) => statuses.push(status)})
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1))
    // A service-binding site: the socket opens with no request before it.
    expect(globalThis.fetch).not.toHaveBeenCalled()
    expect(String(FakeWebSocket.instances[0]!.url)).toBe('ws://localhost:5173/api/preview/socket')
    FakeWebSocket.instances[0]!.open()
    expect(statuses).toEqual(['connected'])
    stop()
  })

  test('sends its params (a live ticket) with the socket, the probe and every poll', async () => {
    installSocket()
    vi.useFakeTimers()
    const urls: string[] = []
    globalThis.fetch = siteFetch((url, init) => {
      urls.push(url)
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        )
      })
    })
    const stop = subscribePreviewEvents(() => {}, {params: {ticket: 'drafts.1.sig'}})
    await vi.advanceTimersByTimeAsync(0)
    expect(FakeWebSocket.instances[0]!.url.toString()).toBe(
      'ws://localhost:5173/api/preview/socket?ticket=drafts.1.sig',
    )
    await fallBackToPolling()
    // The probe after the failed socket carries the ticket too.
    expect(vi.mocked(globalThis.fetch).mock.calls[0]![0].toString()).toBe(
      'http://localhost:5173/api/preview/socket?ticket=drafts.1.sig',
    )
    expect(urls).toEqual(['http://localhost:5173/api/preview/events?ticket=drafts.1.sig'])
    stop()
  })

  test('reports polling when the socket never opens and falls back', async () => {
    installSocket()
    vi.useFakeTimers()
    const statuses: PreviewLiveStatus[] = []
    globalThis.fetch = siteFetch(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          )
        }),
    )

    const stop = subscribePreviewEvents(() => {}, {onStatus: (status) => statuses.push(status)})
    await fallBackToPolling()
    expect(statuses).toEqual(['polling'])
    stop()
  })

  test('reports offline after consecutive poll failures, then polling again on success', async () => {
    installSocket()
    vi.useFakeTimers()
    const statuses: PreviewLiveStatus[] = []
    let calls = 0
    globalThis.fetch = siteFetch((_url, init) => {
      if (init?.signal?.aborted) {
        return Promise.reject(new DOMException('aborted', 'AbortError'))
      }
      calls += 1
      if (calls <= 2) return Promise.reject(new Error('hub down'))
      // Successful long poll once, then hold until abort so the loop doesn't spin.
      if (calls === 3) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({cursor: '1', events: []}),
        } as Response)
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        )
      })
    })

    const stop = subscribePreviewEvents(() => {}, {onStatus: (status) => statuses.push(status)})
    await fallBackToPolling()
    expect(statuses).toEqual(['polling'])

    // First failure sleeps 2s; second failure flips to offline.
    await vi.advanceTimersByTimeAsync(2_000)
    await Promise.resolve()
    expect(statuses).toEqual(['polling', 'offline'])

    // Third call succeeds → back to polling.
    await vi.advanceTimersByTimeAsync(2_000)
    await Promise.resolve()
    expect(statuses.at(-1)).toBe('polling')
    stop()
  })

  describe('remote hub (direct connection)', () => {
    const connect = (expiresAt = Date.now() + 600_000) =>
      new Response(
        JSON.stringify({
          socket: 'wss://hub.example/socket?token=T1',
          events: 'https://hub.example/events?token=T1',
          expiresAt,
        }),
        {headers: {'content-type': 'application/json'}},
      )

    test('asks for hub URLs only after the same-origin socket fails', async () => {
      installSocket()
      globalThis.fetch = vi.fn(() => Promise.resolve(connect())) as unknown as typeof fetch
      const statuses: PreviewLiveStatus[] = []
      const stop = subscribePreviewEvents(() => {}, {onStatus: (status) => statuses.push(status)})
      await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1))
      expect(String(FakeWebSocket.instances[0]!.url)).toBe('ws://localhost:5173/api/preview/socket')
      expect(globalThis.fetch).not.toHaveBeenCalled()
      FakeWebSocket.instances[0]!.close()
      await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2))
      expect(globalThis.fetch).toHaveBeenCalledTimes(1)
      expect(String(FakeWebSocket.instances[1]!.url)).toBe('wss://hub.example/socket?token=T1')
      FakeWebSocket.instances[1]!.open()
      expect(statuses).toEqual(['connected'])
      stop()
    })

    test('with `direct`, asks first and opens the socket on the hub', async () => {
      installSocket()
      globalThis.fetch = vi.fn(() => Promise.resolve(connect())) as unknown as typeof fetch
      const stop = subscribePreviewEvents(() => {}, {direct: true})
      await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1))
      expect(String(FakeWebSocket.instances[0]!.url)).toBe('wss://hub.example/socket?token=T1')
      stop()
    })

    test('long-polls the hub without cookies, and asks for a new token after a 401', async () => {
      installSocket()
      vi.useFakeTimers()
      const polls: {url: string; credentials?: RequestCredentials}[] = []
      let probes = 0
      globalThis.fetch = vi.fn((url: string | URL, init?: RequestInit) => {
        if (isProbe(init)) {
          probes += 1
          return Promise.resolve(connect())
        }
        polls.push({url: String(url), credentials: init?.credentials})
        if (polls.length === 1) return Promise.resolve(new Response('expired', {status: 401}))
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          )
        })
      }) as unknown as typeof fetch

      const stop = subscribePreviewEvents(() => {}, {direct: true})
      await fallBackToPolling()
      await vi.advanceTimersByTimeAsync(2_000)
      expect(polls[0]).toEqual({url: 'https://hub.example/events?token=T1', credentials: 'omit'})
      expect(polls).toHaveLength(2)
      // One probe to start; each refused socket asks again (2); the 401 asks again.
      expect(probes).toBe(4)
      stop()
    })

    test('stops when the site has nothing to follow', async () => {
      installSocket()
      globalThis.fetch = vi.fn(() =>
        Promise.resolve(new Response(null, {status: 204})),
      ) as unknown as typeof fetch
      const stop = subscribePreviewEvents(() => {})
      await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1))
      FakeWebSocket.instances[0]!.close()
      await new Promise((resolve) => setTimeout(resolve, 10))
      // One probe after the failed socket; no retry and no polling.
      expect(globalThis.fetch).toHaveBeenCalledTimes(1)
      expect(FakeWebSocket.instances).toHaveLength(1)
      stop()
    })
  })
})
