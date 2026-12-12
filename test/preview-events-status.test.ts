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

  message(data: unknown) {
    this.#emit('message', {data: JSON.stringify(data)})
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

  /** Fail the WebSocket path twice so subscribePreviewEvents falls back to long polling. */
  async function fallBackToPolling() {
    FakeWebSocket.instances[0]!.close()
    await vi.advanceTimersByTimeAsync(2_000)
    FakeWebSocket.instances[1]!.close()
    await Promise.resolve()
  }

  test('reports connected when the socket opens', () => {
    installSocket()
    const statuses: PreviewLiveStatus[] = []
    const stop = subscribePreviewEvents(() => {}, {onStatus: (status) => statuses.push(status)})
    FakeWebSocket.instances[0]!.open()
    expect(statuses).toEqual(['connected'])
    stop()
  })

  test('warns once in the console while the hub says it runs refetch-only', () => {
    installSocket()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const stop = subscribePreviewEvents(() => {})
    const socket = FakeWebSocket.instances[0]!
    socket.open()
    socket.message({cursor: 'e:1', events: [], notice: 'refetch-only'})
    socket.message({cursor: 'e:1', events: [], notice: 'refetch-only'})
    const warned = warn.mock.calls.filter(([line]) => String(line).includes('refetch-only'))
    expect(warned).toHaveLength(1)
    warn.mockRestore()
    stop()
  })

  test('sends its params (a live ticket) with the socket and every poll', async () => {
    installSocket()
    vi.useFakeTimers()
    const urls: string[] = []
    globalThis.fetch = vi.fn((url: URL | string, init?: RequestInit) => {
      urls.push(String(url))
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        )
      })
    }) as typeof fetch
    const stop = subscribePreviewEvents(() => {}, {params: {ticket: 'drafts.1.sig'}})
    expect(FakeWebSocket.instances[0]!.url.toString()).toBe(
      'ws://localhost:5173/api/preview/socket?ticket=drafts.1.sig',
    )
    await fallBackToPolling()
    expect(urls).toEqual(['http://localhost:5173/api/preview/events?ticket=drafts.1.sig'])
    stop()
  })

  test('reports polling when the socket never opens and falls back', async () => {
    installSocket()
    vi.useFakeTimers()
    const statuses: PreviewLiveStatus[] = []
    globalThis.fetch = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          )
        }),
    ) as typeof fetch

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
    globalThis.fetch = vi.fn((_url: string, init?: RequestInit) => {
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
    }) as typeof fetch

    const stop = subscribePreviewEvents(() => {}, {onStatus: (status) => statuses.push(status)})
    await fallBackToPolling()
    expect(statuses).toEqual(['polling'])

    // First failure sleeps up to 2s; second failure flips to offline.
    await vi.advanceTimersByTimeAsync(2_000)
    await Promise.resolve()
    expect(statuses).toEqual(['polling', 'offline'])

    // Third call (after a doubled, jittered delay) succeeds → back to polling.
    await vi.advanceTimersByTimeAsync(4_000)
    await Promise.resolve()
    expect(statuses.at(-1)).toBe('polling')
    stop()
  })
})
