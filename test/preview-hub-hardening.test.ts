import {afterEach, describe, expect, test, vi} from 'vitest'

import previewHubWorker, {PREVIEW_HUB_SECRET_HEADER, type PreviewHubEnv} from '../src/cloudflare'
import {Mirror, MirrorBudgetError} from '../src/cloudflare/mirror'
import {parseSse} from '../src/cloudflare/sse'
import {parseRetryAfter, sameSecret, utf8Length} from '../src/cloudflare/util'
import {
  createPreviewHubClient,
  PREVIEW_HUB_TIMEOUT_MS,
  PreviewHubError,
  type PreviewHubFetcher,
} from '../src/server/preview-hub'
import {
  createHub,
  fakeSanity,
  hubEnv,
  openSocket,
  poll,
  sleep,
  stubWebSockets,
  until,
} from './stubs/hub-harness'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const QUERY = '*[_type == "page"]{_id, title}'
const HOME = {_id: 'home', _type: 'page', title: 'Home'}

/** Fake `Date` only, so timers (the backoff, `until`) run for real. */
function setup(vars?: Partial<PreviewHubEnv>, toFake: ('Date' | 'setInterval')[] = ['Date']) {
  vi.useFakeTimers({
    toFake: [...toFake, ...(toFake.includes('setInterval') ? ['clearInterval' as const] : [])],
  })
  vi.setSystemTime(1_000_000)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const sanity = fakeSanity([{...HOME}])
  return {sanity, ...createHub(vars)}
}

describe('parseSse', () => {
  test('a keepalive comment yields no event but reports activity', async () => {
    const encoder = new TextEncoder()
    let controller!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({start: (c) => void (controller = c)})
    const onActivity = vi.fn()
    const events = parseSse(body, onActivity)[Symbol.asyncIterator]()

    const next = events.next()
    controller.enqueue(encoder.encode(':\n\n'))
    await until(() => onActivity.mock.calls.length === 1)
    controller.enqueue(encoder.encode('event: welcome\ndata: {}\n\n'))
    expect((await next).value).toEqual({id: undefined, event: 'welcome', data: '{}'})
    expect(onActivity).toHaveBeenCalledTimes(2)
  })
})

describe('upstream streams', () => {
  test('a silent Live stream is dropped and reconnected; keepalives keep it', async () => {
    const {sanity, hub, stats} = setup(undefined, ['Date', 'setInterval'])
    await hub.query(QUERY)
    await until(() => sanity.connects.live === 1 && sanity.connects.listen === 1)

    // Keepalive comments every 30 s: never stalled.
    for (let i = 0; i < 4; i++) {
      sanity.sendRaw('live', ': \n\n')
      sanity.sendRaw('listen', ':\n\n')
      await sleep(10)
      vi.advanceTimersByTime(30_000)
      sanity.sendRaw('listen', ':\n\n')
      await sleep(10)
    }
    expect(sanity.connects.live).toBe(1)

    // No byte for 90 s: dropped, and reconnected after the backoff.
    vi.advanceTimersByTime(45_000)
    expect(sanity.connects.live).toBe(1)
    vi.advanceTimersByTime(50_000)
    await until(() => sanity.connects.live === 2, 3_000)
    const {upstream} = await stats()
    expect(upstream['Live Content API']).toMatchObject({stalls: 1})
    expect(upstream['Live Content API'].error).toMatch(/stalled/)
  })

  test('a silent /listen stream is dropped after 45 s', async () => {
    const {sanity, hub, stats} = setup(undefined, ['Date', 'setInterval'])
    await hub.query(QUERY)
    await until(() => sanity.connects.listen === 1)
    vi.advanceTimersByTime(40_000)
    await sleep(10)
    expect(sanity.connects.listen).toBe(1)
    vi.advanceTimersByTime(10_000)
    await until(() => sanity.connects.listen === 2, 3_000)
    expect((await stats()).upstream.Listener.stalls).toBe(1)
  })

  test('the backoff starts over only after a connection lived a while', async () => {
    const {sanity, hub} = setup()
    await hub.query(QUERY)
    await until(() => sanity.connects.live === 1)
    // Connects and ends at once: 1 s, then 2 s.
    sanity.close('live')
    await until(() => sanity.connects.live === 2, 3_000)
    sanity.close('live')
    await until(() => sanity.connects.live === 3, 4_000)
    const [, second, third] = sanity.connectedAt.live
    expect(third - second).toBeGreaterThan(1_800)

    // This one lived over a minute: back to 1 s.
    vi.setSystemTime(Date.now() + 61_000)
    sanity.close('live')
    await until(() => sanity.connects.live === 4, 3_000)
    expect(sanity.connectedAt.live[3] - sanity.connectedAt.live[2]).toBeLessThan(1_600)
  }, 15_000)

  test('a malformed event is skipped without dropping the stream', async () => {
    const {sanity, hub, stats} = setup()
    await hub.query(QUERY)
    await until(() => sanity.live !== null)
    sanity.sendRaw('live', 'id: 1\ndata: {not json\n\n')
    sanity.docs = [{...HOME, title: 'Home 2'}]
    sanity.sendTags(['s1'])
    await until(() => sanity.queries === 2)
    expect(sanity.connects.live).toBe(1)
    expect((await stats()).upstream['Live Content API'].skipped).toBe(1)
  })
})

describe('mirror memory budget', () => {
  test('over the budget, the mirror stays empty and is not loaded again until cleared', async () => {
    let loads = 0
    const mirror = new Mirror(
      async (_query, _params, options) => {
        loads++
        expect(options?.maxBytes).toBe(100)
        throw new MirrorBudgetError(150, 100)
      },
      {maxBytes: 100},
    )
    expect(mirror.state).toBe('idle')
    await expect(mirror.ready()).rejects.toBeInstanceOf(MirrorBudgetError)
    expect(mirror.state).toBe('over-budget')
    await expect(mirror.ready()).rejects.toBeInstanceOf(MirrorBudgetError)
    expect(loads).toBe(1)
    mirror.clear()
    expect(mirror.state).toBe('idle')
  })

  test('the default budget is passed to the bulk load; 0 means none', async () => {
    const seen: unknown[] = []
    const fetchRaw = async (_q: string, _p?: unknown, options?: {maxBytes?: number}) => {
      seen.push(options?.maxBytes)
      return []
    }
    await new Mirror(fetchRaw).ready()
    await new Mirror(fetchRaw, {maxBytes: 0}).ready()
    expect(seen).toEqual([16_000_000, 0])
  })

  test('names remembered as missing are bounded', async () => {
    const mirror = new Mirror(async () => [])
    await mirror.ensure(Array.from({length: 10_001}, (_, i) => `slug-${i}`))
    expect(mirror.missingCount).toBe(10_001)
    await mirror.ensure(['one-more'])
    expect(mirror.missingCount).toBe(1)
  })

  test('a hub over its budget runs refetch-only, and says so loudly', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const {sanity, hub, entry, stats} = setup({PREVIEW_HUB_MIRROR_MAX_BYTES: '10'})
    await hub.query(QUERY)
    await until(async () => (await stats()).refetchOnly === true)
    // Once, in the hub's logs, with what to do about it.
    const logged = errors.mock.calls.filter(([line]) => String(line).includes('refetch-only'))
    expect(logged).toHaveLength(1)
    expect(String(logged[0][0])).toContain('PREVIEW_HUB_ON_DEMAND_TYPES')
    errors.mockRestore()
    // Every message to a tab carries the notice (the tab warns in its console).
    expect(await poll(hub)).toMatchObject({notice: 'refetch-only'})
    const s = await stats()
    expect(s).toMatchObject({mirrorState: 'over-budget', mirrorMaxBytes: 10, mirror: false})
    expect(s.mirrorBytes).toBeGreaterThan(10)

    // No local evaluation: the query is never judged, and Live events still refetch it.
    await sleep(1_000)
    expect((await entry()).local).toBe('unknown')
    const {cursor} = await poll(hub)
    sanity.docs = [{...HOME, title: 'Home 2'}]
    sanity.sendTags(['s1'])
    const {events} = await poll(hub, cursor)
    expect(Object.values(events[0].results!)).toEqual([[{_id: 'home', title: 'Home 2'}]])

    // Unsaved edits have no mirror to show in.
    const response = await hub.fetch(
      new Request('https://hub/overlay', {
        method: 'POST',
        body: JSON.stringify({document: {_id: 'drafts.home', _type: 'page'}, seq: 1}),
      }),
    )
    expect(await response.json()).toEqual({applied: false})
  })

  test('under the budget, /stats shows the loaded size', async () => {
    const {hub, stats} = setup()
    await hub.query(QUERY)
    await until(async () => (await stats()).mirrorState === 'loaded')
    const s = await stats()
    expect(s.refetchOnly).toBe(false)
    expect(s.mirrorBytes).toBeGreaterThan(0)
    expect(s.mirrorMaxBytes).toBe(16_000_000)
  })
})

describe('refetch resilience', () => {
  async function held() {
    const ctx = setup()
    await ctx.hub.query(QUERY)
    const {cursor} = await poll(ctx.hub)
    return {...ctx, cursor}
  }

  test('a failed refetch is retried while the held result is served', async () => {
    const {sanity, hub, cursor} = await held()
    sanity.respond = (n) => (n === 2 ? new Response('down', {status: 503}) : undefined)
    sanity.docs = [{...HOME, title: 'Home 2'}]
    sanity.sendTags(['s1'])
    await until(() => sanity.queries === 2)
    expect(await hub.query(QUERY)).toEqual([{_id: 'home', title: 'Home'}])

    const {events} = await poll(hub, cursor)
    expect(sanity.queries).toBe(3)
    expect(Object.values(events[0].results!)).toEqual([[{_id: 'home', title: 'Home 2'}]])
  })

  test('a 429 pauses every request for its Retry-After', async () => {
    const {sanity, hub, stats} = await held()
    sanity.respond = (n) =>
      n === 2 ? new Response('slow down', {status: 429, headers: {'retry-after': '2'}}) : undefined
    sanity.sendTags(['s1'])
    await until(() => sanity.queries === 2)
    await sleep(50)
    const s = await stats()
    expect(s.sanityPausedMs).toBe(2_000)
    expect(s.refetchRetrying).toBe(1)
    // Date is frozen, so the pause holds: a new Live event sends no request meanwhile.
    sanity.sendTags(['s1'])
    await sleep(500)
    expect(sanity.queries).toBe(2)
    expect(await hub.query(QUERY)).toEqual([{_id: 'home', title: 'Home'}])
  })

  test('the entry is dropped and published only after the retries', async () => {
    const {sanity, hub, cursor, entry} = await held()
    sanity.respond = (n) => (n > 1 ? new Response('down', {status: 500}) : undefined)
    sanity.sendTags(['s1'])
    // 1 s, 2 s and 4 s apart.
    await until(() => sanity.queries === 4, 5_000)
    expect(await entry()).toBeDefined()
    const {events} = await poll(hub, cursor)
    expect(sanity.queries).toBe(5)
    expect(events[0].results).toEqual({})
    expect(await entry()).toBeUndefined()
  }, 15_000)

  test('a 4xx other than 429 is not retried', async () => {
    const {sanity, hub, cursor} = await held()
    sanity.respond = (n) => (n === 2 ? new Response('bad', {status: 400}) : undefined)
    sanity.sendTags(['s1'])
    const {events} = await poll(hub, cursor)
    expect(events[0].keys).toHaveLength(1)
    expect(sanity.queries).toBe(2)
  })

  test('a restart refetches at most 4 queries at a time', async () => {
    const {sanity, hub} = setup()
    for (let i = 0; i < 12; i++) await hub.query(`${QUERY}[${i}]`)
    let release!: () => void
    sanity.queryGate = new Promise((resolve) => (release = resolve))
    const before = sanity.queries
    sanity.sendRaw('live', 'event: restart\ndata: {}\n\n')
    await until(() => sanity.queries === before + 4)
    await sleep(100)
    expect(sanity.inflight).toBe(4)
    release()
    sanity.queryGate = null
    await until(() => sanity.queries === before + 12)
    expect(sanity.maxInflight).toBe(4)
  })

  test('a first read retries a 503', async () => {
    const {sanity, hub} = setup()
    sanity.respond = (n) => (n === 1 ? new Response('down', {status: 503}) : undefined)
    expect(await hub.query(QUERY)).toEqual([{_id: 'home', title: 'Home'}])
    expect(sanity.queries).toBe(2)
  })

  test('a first read does not wait out a long Retry-After', async () => {
    const {sanity, hub} = setup()
    sanity.respond = () => new Response('slow', {status: 429, headers: {'retry-after': '30'}})
    await expect(hub.query(QUERY)).rejects.toThrow(/429/)
    expect(sanity.queries).toBe(1)
  })
})

describe('pushed message size', () => {
  const big = (i: number) => ({_id: `p${i}`, _type: 'page', body: 'x'.repeat(200_000)})

  test('a catch-up carries results up to 1 MB in all; other keys go alone', async () => {
    const {sanity, hub} = setup()
    sanity.docs = Array.from({length: 8}, (_, i) => big(i))
    for (let i = 0; i < 8; i++) await hub.query(`*[_id == "p${i}"][0]{_id, body}`)
    const {cursor} = await poll(hub)
    sanity.docs = sanity.docs.map((doc) => ({...doc, body: 'y'.repeat(200_000)}))
    sanity.sendTags(['s1'])
    await until(() => sanity.queries === 16)
    await sleep(50)
    const {events} = await poll(hub, cursor)
    const keys = events.flatMap((event) => event.keys)
    const results = Object.assign({}, ...events.map((event) => event.results))
    expect(keys).toHaveLength(8)
    expect(Object.keys(results)).toHaveLength(4)
    expect(JSON.stringify(results).length).toBeLessThan(1_000_000)
  })

  test('a WebSocket push is bounded the same way', async () => {
    const {sanity, hub} = setup()
    const servers = stubWebSockets()
    sanity.docs = Array.from({length: 8}, (_, i) => big(i))
    for (let i = 0; i < 8; i++) await hub.query(`*[_id == "p${i}"][0]{_id, body}`)
    const socket = await openSocket(hub, servers)
    sanity.docs = sanity.docs.map((doc) => ({...doc, body: 'y'.repeat(200_000)}))
    sanity.sendTags(['s1'])
    await until(() => socket.messages().length === 2)
    const [event] = socket.messages()[1].events
    expect(event.keys).toHaveLength(8)
    expect(Object.keys(event.results)).toHaveLength(4)
  })
})

describe('bounded maps', () => {
  test('mirror change times are dropped once they no longer matter', async () => {
    const {sanity, hub, stats} = setup(undefined, ['Date', 'setInterval'])
    await hub.query(QUERY)
    await until(async () => (await stats()).mirrorState === 'loaded')
    sanity.sendMutation({...HOME, title: 'Home 2'})
    await until(async () => (await stats()).sizes.changedAt === 1)
    vi.advanceTimersByTime(4 * 60_000)
    expect((await stats()).sizes.changedAt).toBe(1)
    vi.advanceTimersByTime(2 * 60_000)
    expect((await stats()).sizes.changedAt).toBe(0)
  })

  test('labels of queries that failed to load are trimmed', async () => {
    const {sanity, hub, stats} = setup(undefined, ['Date', 'setInterval'])
    sanity.respond = () => new Response('bad', {status: 400})
    await expect(hub.query(QUERY, {}, 'getPage')).rejects.toThrow(/400/)
    expect((await stats()).sizes.labels).toBe(1)
    vi.advanceTimersByTime(60_000)
    expect((await stats()).sizes.labels).toBe(0)
  })

  test('labels of evicted queries go with them', async () => {
    const {hub, stats} = setup()
    for (let i = 0; i < 510; i++) await hub.query(`${QUERY}[${i}]`, {}, `label${i}`)
    const s = await stats()
    expect(s.entries).toBe(500)
    expect(s.sizes.labels).toBe(500)
  }, 15_000)
})

describe('sockets', () => {
  test('hello, resume by cursor, and reset for an unknown cursor', async () => {
    const {sanity, hub} = setup()
    const servers = stubWebSockets()
    await hub.query(QUERY, {}, 'getPage')

    const first = await openSocket(hub, servers)
    const [hello] = first.messages()
    expect(hello).toEqual({cursor: expect.stringMatching(/^\w+:0$/), events: []})

    sanity.docs = [{...HOME, title: 'Home 2'}]
    sanity.sendTags(['s1'])
    await until(() => first.messages().length === 2)
    first.close()

    const resumed = await openSocket(hub, servers, hello.cursor)
    const [catchUp] = resumed.messages()
    expect(catchUp.reset).toBeUndefined()
    expect(catchUp.events).toHaveLength(1)
    expect(Object.values(catchUp.events[0].results)).toEqual([[{_id: 'home', title: 'Home 2'}]])
    expect(Object.values(catchUp.events[0].labels)).toEqual([['getPage']])

    const stranger = await openSocket(hub, servers, 'deadbeef:3')
    expect(stranger.messages()[0]).toMatchObject({reset: true, events: []})
  })

  test('the hub closes a socket after its maximum age, with jitter', async () => {
    const {hub, stats} = createHub()
    const servers = stubWebSockets()
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    const socket = await openSocket(hub, servers)
    expect((await stats()).sockets).toBe(1)
    vi.advanceTimersByTime(17 * 60_000)
    expect(socket.closed).toBeNull()
    vi.advanceTimersByTime(60_000)
    expect(socket.closed).toEqual({code: 1000, reason: 'Reconnect'})
    expect((await stats()).sockets).toBe(0)
  })

  test('a socket the tab closes first clears its timer', async () => {
    const {hub} = createHub()
    const servers = stubWebSockets()
    vi.useFakeTimers()
    const socket = await openSocket(hub, servers)
    socket.close(1001)
    expect(vi.getTimerCount()).toBe(0)
  })

  test('an unsaved edit is measured in bytes, not characters', async () => {
    const {hub} = setup()
    // 400k characters, 1.2 MB.
    const document = {_id: 'drafts.home', _type: 'page', title: '€'.repeat(400_000)}
    const response = await hub.fetch(
      new Request('https://hub/overlay', {
        method: 'POST',
        body: JSON.stringify({document, seq: 1}),
      }),
    )
    expect(await response.json()).toEqual({applied: false})
  })
})

describe('hub Worker authentication', () => {
  function worker(vars: Partial<PreviewHubEnv> = {}) {
    const names: string[] = []
    const env = hubEnv({
      ...vars,
      PREVIEW_HUB: {
        getByName: (name) => {
          names.push(name)
          return {fetch: async () => new Response('ok')}
        },
      },
    })
    const call = (headers: Record<string, string> = {}) =>
      previewHubWorker.fetch(new Request('https://hub/stats', {headers}), env)
    return {call, names}
  }

  test('without PREVIEW_HUB_SECRET, requests pass as before', async () => {
    const {call, names} = worker()
    expect((await call()).status).toBe(200)
    expect(names).toEqual(['drafts'])
  })

  test('one instance per perspective; per deployed version with persistence off', async () => {
    const off = worker({PREVIEW_HUB_PERSIST: 'off'})
    await off.call({'x-preview-perspective': 'rA,drafts'})
    expect(off.names).toEqual(['rA,drafts|v1'])
    const on = worker({PREVIEW_HUB_PERSIST: 'on'})
    await on.call({'x-preview-perspective': 'rA,drafts'})
    expect(on.names).toEqual(['rA,drafts'])
  })

  test('with it, a request needs the matching header', async () => {
    const {call, names} = worker({PREVIEW_HUB_SECRET: 's3cret'})
    expect((await call()).status).toBe(401)
    expect((await call({[PREVIEW_HUB_SECRET_HEADER]: 'wrong'})).status).toBe(401)
    expect((await call({[PREVIEW_HUB_SECRET_HEADER]: 's3cret!'})).status).toBe(401)
    expect(names).toEqual([])
    const ok = await call({
      [PREVIEW_HUB_SECRET_HEADER]: 's3cret',
      'x-preview-perspective': 'rA,drafts',
    })
    expect(ok.status).toBe(200)
    expect(names).toEqual(['rA,drafts'])
  })

  test('sameSecret', async () => {
    expect(await sameSecret('a', 'a')).toBe(true)
    expect(await sameSecret('a', 'b')).toBe(false)
    expect(await sameSecret('', 'a')).toBe(false)
    expect(await sameSecret(null, 'a')).toBe(false)
  })
})

describe('createPreviewHubClient', () => {
  function service(handler: (request: Request) => Promise<Response> | Response) {
    const requests: Request[] = []
    const fetcher: PreviewHubFetcher = {
      fetch: async (input, init) => {
        const request = new Request(input, init)
        requests.push(request)
        return handler(request)
      },
    }
    return {fetcher, requests}
  }

  test('sends the secret on every call', async () => {
    const {fetcher, requests} = service((request) =>
      new URL(request.url).pathname === '/overlay'
        ? Response.json({applied: true})
        : Response.json({result: 1}),
    )
    let secret = 'one'
    const {hubFor} = createPreviewHubClient(() => fetcher, {secret: () => secret})
    const hub = hubFor('drafts')!
    await hub.query('*')
    await hub.overlay({_id: 'drafts.a'}, 1)
    await hub.debug('/stats')
    await hub.events('?after=x', new AbortController().signal)
    await hub.socket('')
    secret = 'two'
    await hub.editSocket()
    expect(requests.map((r) => r.headers.get('x-preview-hub-secret'))).toEqual([
      'one',
      'one',
      'one',
      'one',
      'one',
      'two',
    ])
    expect(requests.every((r) => r.headers.get('x-preview-perspective') === 'drafts')).toBe(true)
    expect(requests[5].headers.get('x-live-edit')).toBe('1')
  })

  test('a string secret; none sends no header', async () => {
    const {fetcher, requests} = service(() => Response.json({result: 1}))
    await createPreviewHubClient(() => fetcher, {secret: 'abc'})
      .hubFor('drafts')!
      .query('*')
    await createPreviewHubClient(() => fetcher)
      .hubFor('drafts')!
      .query('*')
    expect(requests.map((r) => r.headers.get('x-preview-hub-secret'))).toEqual(['abc', null])
  })

  test('query() and overlay() time out with a PreviewHubError', async () => {
    expect(PREVIEW_HUB_TIMEOUT_MS).toBe(10_000)
    let aborted = false
    const {fetcher} = service(
      (request) =>
        new Promise<Response>((_, reject) => {
          request.signal.addEventListener('abort', () => {
            aborted = true
            reject(new Error('aborted'))
          })
        }),
    )
    const hub = createPreviewHubClient(() => fetcher, {timeoutMs: 50}).hubFor('drafts')!
    const error = await hub.query('*').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(PreviewHubError)
    expect(error).toMatchObject({code: 'timeout'})
    expect(aborted).toBe(true)
    await expect(hub.overlay({_id: 'drafts.a'}, 1)).rejects.toMatchObject({code: 'timeout'})
  })

  test('HTTP and network failures are PreviewHubErrors', async () => {
    const http = service(() => new Response('nope', {status: 401}))
    const error = await createPreviewHubClient(() => http.fetcher)
      .hubFor('drafts')!
      .query('*')
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(PreviewHubError)
    expect(error).toMatchObject({code: 'http', status: 401})

    const down = service(() => {
      throw new TypeError('binding failed')
    })
    await expect(
      createPreviewHubClient(() => down.fetcher)
        .hubFor('drafts')!
        .overlay({_id: 'drafts.a'}, 1),
    ).rejects.toMatchObject({code: 'network', name: 'PreviewHubError'})

    const garbled = service(() => new Response('<html>', {status: 200}))
    await expect(
      createPreviewHubClient(() => garbled.fetcher)
        .hubFor('drafts')!
        .query('*'),
    ).rejects.toMatchObject({code: 'network'})
  })
})

describe('helpers', () => {
  test('utf8Length', () => {
    for (const text of ['', 'abc', 'é', '€', '😀', 'a€😀b', '\ud800', '\ud800x']) {
      expect(utf8Length(text)).toBe(new TextEncoder().encode(text).length)
    }
  })

  test('parseRetryAfter', () => {
    const now = Date.parse('2026-12-01T00:00:00Z')
    expect(parseRetryAfter(null)).toBeNull()
    expect(parseRetryAfter('3')).toBe(3_000)
    expect(parseRetryAfter('Tue, 01 Dec 2026 00:00:05 GMT', now)).toBe(5_000)
    expect(parseRetryAfter('Mon, 30 Nov 2026 00:00:00 GMT', now)).toBe(0)
    expect(parseRetryAfter('soon')).toBeNull()
  })
})
