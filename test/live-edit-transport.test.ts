import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest'
import type {SanityClient} from 'sanity'

vi.mock('@sanity/preview-url-secret/create-secret', () => ({
  createPreviewSecret: vi.fn(async () => ({secret: 'secret'})),
}))

import {createPreviewSecret} from '@sanity/preview-url-secret/create-secret'
import {createLiveEditTransport, IDLE_CLOSE_MS} from '../src/studio/live-edit-transport'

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

  message(data: string) {
    this.#emit('message', {data})
  }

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
const edits = (socket: FakeWebSocket) =>
  socket.sent.filter((data) => data !== 'ping').map((data) => JSON.parse(data))

type Call = {url: string; body: {document?: {_id: string}; seq?: number}}

/** `fetch` answering live-edit POSTs with `status()` and session requests with 204. */
function installFetch(status: (call: Call) => number = () => 202) {
  const posts: Call[] = []
  const sessions: string[] = []
  globalThis.fetch = vi.fn(async (url: URL | string, init?: RequestInit) => {
    const href = String(url)
    if (href.includes('/session?')) {
      sessions.push(href)
      return new Response(null, {status: 204})
    }
    const call = {url: href, body: JSON.parse(String(init?.body))}
    posts.push(call)
    return new Response(null, {status: status(call)})
  }) as typeof fetch
  return {posts, sessions}
}

const client = {} as SanityClient
const doc = (title: string) => ({_id: 'drafts.home', _type: 'page', title})

const originalWebSocket = globalThis.WebSocket
const originalFetch = globalThis.fetch

beforeEach(() => {
  vi.useFakeTimers({now: 1_000_000})
  vi.stubGlobal('location', {href: 'https://shop.example/studio', origin: 'https://shop.example'})
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', Object.assign(new EventTarget(), {visibilityState: 'visible'}))
  globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.mocked(createPreviewSecret).mockClear()
  FakeWebSocket.instances = []
  FakeWebSocket.silentClose = false
  globalThis.WebSocket = originalWebSocket
  globalThis.fetch = originalFetch
})

function transport() {
  return createLiveEditTransport('/api/preview/live-edit', '/studio', 'test')
}

/** A transport with its edit socket open. */
async function connected() {
  const live = transport()
  const ready = live.editSocket(client, 'u1')
  sockets()[0]!.open()
  await ready
  return live
}

describe('live-edit transport: seq', () => {
  test('starts from the clock and only goes up, across POSTs and the socket', async () => {
    const {posts} = installFetch()
    const live = transport()
    live.queue(doc('A'), client, 'u1')
    await vi.advanceTimersByTimeAsync(0)
    expect(posts[0]!.body.seq).toBeGreaterThanOrEqual(1_000_000)

    sockets()[0]!.open()
    await vi.advanceTimersByTimeAsync(20)
    live.queue(doc('AB'), client, 'u1')
    const [onSocket] = edits(sockets()[0]!)
    expect(onSocket.document.title).toBe('AB')
    expect(onSocket.seq).toBeGreaterThan(posts[0]!.body.seq!)
  })

  test('a second Studio (or a reload) starts above the first', async () => {
    const {posts} = installFetch()
    const first = transport()
    for (let i = 0; i < 50; i++) {
      first.queue(doc(`A${i}`), client, 'u1')
      await vi.advanceTimersByTimeAsync(20)
    }
    const second = transport()
    second.queue(doc('B'), client, 'u1')
    await vi.advanceTimersByTimeAsync(0)
    expect(posts.at(-1)!.body.seq).toBeGreaterThan(posts.at(-2)!.body.seq!)
  })
})

describe('live-edit transport: a socket that stops answering', () => {
  test('an edit is confirmed with a ping; no answer drops the socket and resends it as a POST', async () => {
    const {posts} = installFetch()
    FakeWebSocket.silentClose = true
    const live = await connected()
    live.queue(doc('A'), client, 'u1')
    expect(edits(sockets()[0]!)).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sockets()[0]!.sent.at(-1)).toBe('ping')

    await vi.advanceTimersByTimeAsync(5_000)
    expect(sockets()[0]!.closed).toBe(true)
    expect(posts).toHaveLength(1)
    expect(posts[0]!.body.document).toEqual(doc('A'))
    expect(posts[0]!.body.seq).toBeGreaterThan(edits(sockets()[0]!)[0].seq)
    // … and the socket reopens for the next edit.
    expect(sockets()).toHaveLength(2)
  })

  test('edits the hub confirmed are not sent again', async () => {
    const {posts} = installFetch()
    const live = await connected()
    live.queue(doc('A'), client, 'u1')
    await vi.advanceTimersByTimeAsync(1_000)
    sockets()[0]!.message('pong')
    sockets()[0]!.serverClose()
    await vi.advanceTimersByTimeAsync(0)
    expect(posts).toHaveLength(0)
  })

  test('the hub closing the socket resends the edit it may not have had', async () => {
    const {posts} = installFetch()
    const live = await connected()
    live.queue(doc('A'), client, 'u1')
    await vi.advanceTimersByTimeAsync(20)
    live.queue(doc('AB'), client, 'u1')
    sockets()[0]!.serverClose()
    await vi.advanceTimersByTimeAsync(0)
    expect(posts.map((post) => post.body.document)).toEqual([doc('AB')])
  })

  test('old unconfirmed edits are not resent', async () => {
    const {posts} = installFetch()
    const live = await connected()
    live.queue(doc('A'), client, 'u1')
    // An old hub that never answers pings would be dropped; here the socket closes much later.
    vi.setSystemTime(Date.now() + 20_000)
    sockets()[0]!.serverClose()
    await vi.advanceTimersByTimeAsync(0)
    expect(posts).toHaveLength(0)
  })

  test('the Studio becoming visible pings the open socket; online reopens a closed one now', async () => {
    installFetch()
    const live = await connected()
    // A document form is open.
    live.retain()
    document.dispatchEvent(new Event('visibilitychange'))
    expect(sockets()[0]!.sent).toEqual(['ping'])
    sockets()[0]!.message('pong')

    sockets()[0]!.serverClose()
    // Without a wake-up, the socket reopens with the next edit.
    expect(sockets()).toHaveLength(1)
    window.dispatchEvent(new Event('online'))
    expect(sockets()).toHaveLength(2)
    void live
  })
})

describe('live-edit transport: session and fallbacks', () => {
  test('a socket that will not open starts a session once, not at every retry', async () => {
    const {posts, sessions} = installFetch()
    const live = transport()
    void live.editSocket(client, 'u1')
    sockets()[0]!.serverClose()
    await vi.advanceTimersByTimeAsync(0)
    expect(sessions).toHaveLength(1)
    lastSocket().serverClose()
    await vi.advanceTimersByTimeAsync(0)

    // Edits go as POSTs; after 30 s, an edit tries the socket again, without a new secret.
    live.queue(doc('A'), client, 'u1')
    await vi.advanceTimersByTimeAsync(0)
    expect(sockets()).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(30_000)
    live.queue(doc('AB'), client, 'u1')
    await vi.advanceTimersByTimeAsync(0)
    expect(sockets()).toHaveLength(3)
    lastSocket().serverClose()
    await vi.advanceTimersByTimeAsync(0)
    expect(sessions).toHaveLength(1)
    expect(createPreviewSecret).toHaveBeenCalledTimes(1)
    expect(posts).toHaveLength(2)
  })

  test('a 401 POST renews the session and retries; refused again, edits pause', async () => {
    let authorized = false
    const {posts, sessions} = installFetch(() => (authorized ? 202 : 401))
    const live = transport()
    live.queue(doc('A'), client, 'u1')
    await vi.advanceTimersByTimeAsync(0)
    expect(sessions).toHaveLength(1)
    expect(posts).toHaveLength(2)

    // Still refused: no new secret per keystroke for 30 s.
    await vi.advanceTimersByTimeAsync(20)
    live.queue(doc('AB'), client, 'u1')
    await vi.advanceTimersByTimeAsync(0)
    expect(posts).toHaveLength(2)

    authorized = true
    await vi.advanceTimersByTimeAsync(30_000)
    live.queue(doc('ABC'), client, 'u1')
    await vi.advanceTimersByTimeAsync(0)
    expect(posts.at(-1)!.body.document).toEqual(doc('ABC'))
  })

  test('503 (no hub) pauses edits for a while instead of for good; 404 stops them', async () => {
    let status = 503
    const {posts} = installFetch(() => status)
    const live = transport()
    live.queue(doc('A'), client, 'u1')
    await vi.advanceTimersByTimeAsync(20)
    live.queue(doc('AB'), client, 'u1')
    await vi.advanceTimersByTimeAsync(0)
    expect(posts).toHaveLength(1)

    status = 404
    await vi.advanceTimersByTimeAsync(30_000)
    live.queue(doc('ABC'), client, 'u1')
    await vi.advanceTimersByTimeAsync(0)
    expect(posts).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    live.queue(doc('ABCD'), client, 'u1')
    await vi.advanceTimersByTimeAsync(0)
    expect(posts).toHaveLength(2)
  })
})

/** The hub answers every ping, so only the idle timer can close the socket. */
function answerPings(socket: FakeWebSocket) {
  const send = socket.send.bind(socket)
  socket.send = (data: string) => {
    send(data)
    if (data === 'ping') queueMicrotask(() => socket.message('pong'))
  }
}

/** `connected()`, with a hub that answers pings. */
async function idleTestConnected() {
  const live = transport()
  const ready = live.editSocket(client, 'u1')
  answerPings(sockets()[0]!)
  sockets()[0]!.open()
  await ready
  return live
}

describe('live-edit transport: no form open, no socket', () => {
  test('a minute after the last form closes, the socket closes, and edits are not sent again', async () => {
    const {posts} = installFetch()
    const live = await idleTestConnected()
    const release = live.retain()
    live.queue(doc('A'), client, 'u1')
    release()
    await vi.advanceTimersByTimeAsync(IDLE_CLOSE_MS - 1)
    expect(sockets()[0]!.closed).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(sockets()[0]!.closed).toBe(true)
    // The ping timer went with it: nothing more is sent, and nothing reopens.
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(sockets()).toHaveLength(1)
    expect(posts).toHaveLength(0)
  })

  test('a form opening within the minute keeps the socket', async () => {
    installFetch()
    const live = await idleTestConnected()
    live.retain()()
    await vi.advanceTimersByTimeAsync(IDLE_CLOSE_MS / 2)
    const release = live.retain()
    await vi.advanceTimersByTimeAsync(IDLE_CLOSE_MS)
    expect(sockets()[0]!.closed).toBe(false)
    release()
  })

  test('while no form is open, waking (visible, online) does not reopen it; the next form does', async () => {
    installFetch()
    const live = await idleTestConnected()
    live.retain()()
    await vi.advanceTimersByTimeAsync(IDLE_CLOSE_MS)
    expect(sockets()[0]!.closed).toBe(true)
    window.dispatchEvent(new Event('online'))
    document.dispatchEvent(new Event('visibilitychange'))
    expect(sockets()).toHaveLength(1)

    live.retain()
    void live.editSocket(client, 'u1')
    expect(sockets()).toHaveLength(2)
  })

  test('a socket still opening when the minute is up closes once open', async () => {
    installFetch()
    const live = transport()
    const release = live.retain()
    const ready = live.editSocket(client, 'u1')
    release()
    await vi.advanceTimersByTimeAsync(IDLE_CLOSE_MS)
    sockets()[0]!.open()
    await ready
    await vi.advanceTimersByTimeAsync(0)
    expect(sockets()[0]!.closed).toBe(true)
  })

  test('releasing twice counts once', async () => {
    installFetch()
    const live = await idleTestConnected()
    const first = live.retain()
    live.retain()
    first()
    first()
    await vi.advanceTimersByTimeAsync(IDLE_CLOSE_MS)
    expect(sockets()[0]!.closed).toBe(false)
  })
})
