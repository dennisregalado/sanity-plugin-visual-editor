import {evaluate, parse} from 'groq-js'
import {afterEach, describe, expect, test, vi} from 'vitest'

import {PreviewHub, type PreviewHubEnv} from '../src/cloudflare'
import {Mirror, parseTypeList} from '../src/cloudflare/mirror'

type Doc = {_id: string; _type: string; [field: string]: unknown}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function runGroq(docs: Doc[], query: string, params: Record<string, unknown> = {}) {
  return (await evaluate(parse(query, {params}), {dataset: docs, params})).get()
}

describe('Mirror document types', () => {
  function mirrorOver(docs: Doc[], options?: ConstructorParameters<typeof Mirror>[1]) {
    const queries: string[] = []
    const mirror = new Mirror(async (query, params) => {
      queries.push(query)
      return runGroq(docs, query, params)
    }, options)
    return {mirror, queries}
  }

  const docs: Doc[] = [
    {_id: 'home', _type: 'page', title: 'Home'},
    {_id: 'p1', _type: 'product', title: 'Chair'},
    {_id: 'v1', _type: 'productVariant', title: 'Oak'},
    {_id: 'f1', _type: 'formSubmission', email: 'a@example.com'},
  ]

  test('defaults keep products on demand and variants off /listen', async () => {
    const {mirror, queries} = mirrorOver(docs)
    await mirror.ready()
    expect(queries[0]).toBe('*[!(_type in ["product","productVariant"]) && !(_id in path("_.**"))]')
    expect(mirror.listenQuery).toBe('*[!(_type in ["productVariant"]) && !(_id in path("_.**"))]')
    expect(await mirror.evaluate('*[]._id', {}, 'drafts')).toEqual(['home', 'f1'])
  })

  test('configured types replace the defaults', async () => {
    const {mirror, queries} = mirrorOver(docs, {
      onDemandTypes: ['formSubmission'],
      listenExcludedTypes: ['formSubmission'],
    })
    await mirror.ready()
    expect(queries[0]).toBe('*[!(_type in ["formSubmission"]) && !(_id in path("_.**"))]')
    expect(mirror.listenQuery).toBe(queries[0])
    expect(await mirror.evaluate('*[]._id', {}, 'drafts')).toEqual(['home', 'p1', 'v1'])
    // Untracked on-demand documents are ignored; others apply.
    expect(mirror.apply('f2', {_id: 'f2', _type: 'formSubmission'}, 'appear')).toBe(false)
    expect(mirror.apply('p2', {_id: 'p2', _type: 'product'}, 'appear')).toBe(true)
    // An on-demand document is fetched when referenced, then kept current.
    expect(
      await mirror.evaluate('*[_id == "home"][0]{"f": *[_id == "f1"][0]._id}', {}, 'drafts'),
    ).toEqual({f: null})
    await mirror.ensure(['f1'])
    expect(mirror.apply('f1', {_id: 'f1', _type: 'formSubmission', email: 'b'}, 'update')).toBe(
      true,
    )
  })

  test('types left out of /listen are on demand too; empty lists hold everything', async () => {
    const excluded = mirrorOver(docs, {onDemandTypes: [], listenExcludedTypes: ['formSubmission']})
    await excluded.mirror.ready()
    expect(excluded.queries[0]).toBe('*[!(_type in ["formSubmission"]) && !(_id in path("_.**"))]')

    const all = mirrorOver(docs, {onDemandTypes: [], listenExcludedTypes: []})
    await all.mirror.ready()
    expect(all.queries[0]).toBe('*[!(_id in path("_.**"))]')
    expect(all.mirror.listenQuery).toBe('*[!(_id in path("_.**"))]')
  })

  test('parseTypeList', () => {
    expect(parseTypeList(undefined)).toBeUndefined()
    expect(parseTypeList('')).toEqual([])
    expect(parseTypeList(' formSubmission, , secret ')).toEqual(['formSubmission', 'secret'])
  })
})

/** A fake Sanity API: query (raw and perspective), `/listen` and Live Content API streams. */
function fakeSanity(docs: Doc[]) {
  const encoder = new TextEncoder()
  const sanity = {
    docs,
    /** Fail the mirror's bulk load (raw query) while true. */
    failRaw: false,
    /** Hold the mirror's bulk load until resolved. */
    gate: null as Promise<void> | null,
    /** Perspective (non-raw) queries answered. */
    queries: 0,
    /** Hold perspective queries until resolved (a slow Sanity answer). */
    queryGate: null as Promise<void> | null,
    listenUrl: null as URL | null,
    listen: null as ReadableStreamDefaultController<Uint8Array> | null,
    /** A `/listen` mutation with its result: a save the mirror sees before the query API. */
    sendMutation(doc: Doc) {
      sanity.listen!.enqueue(
        encoder.encode(
          `event: mutation\ndata: ${JSON.stringify({documentId: doc._id, transition: 'update', result: doc})}\n\n`,
        ),
      )
    },
    live: null as ReadableStreamDefaultController<Uint8Array> | null,
    liveId: 0,
    sendTags(tags: string[]) {
      sanity.live!.enqueue(
        encoder.encode(`id: ${++sanity.liveId}\ndata: ${JSON.stringify({tags})}\n\n`),
      )
    },
  }

  const stream = (signal?: AbortSignal | null) => {
    let controller!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({start: (c) => void (controller = c)})
    signal?.addEventListener('abort', () => controller.error(new Error('aborted')))
    return {body, controller}
  }

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: URL | string, init: RequestInit = {}) => {
      const url = new URL(String(input))
      const kind = url.pathname.split('/')[3]
      if (kind === 'listen' || kind === 'live') {
        const {body, controller} = stream(init.signal)
        if (kind === 'listen') {
          sanity.listenUrl = url
          sanity.listen = controller
        } else sanity.live = controller
        return new Response(body)
      }
      const {query, params} = JSON.parse(String(init.body))
      if (url.searchParams.get('perspective') === 'raw') {
        if (query.startsWith('*[!(')) {
          if (sanity.failRaw) return new Response('boom', {status: 500})
          await sanity.gate
        }
      } else {
        sanity.queries++
        await sanity.queryGate
      }
      // Only published documents, so every perspective sees the same documents.
      return Response.json({result: await runGroq(sanity.docs, query, params), syncTags: ['s1']})
    }),
  )
  return sanity
}

function createHub(vars: Partial<PreviewHubEnv> = {}) {
  const env: PreviewHubEnv = {
    CF_VERSION_METADATA: {id: 'v1'},
    SANITY_PROJECT_ID: 'p',
    SANITY_DATASET: 'ds',
    SANITY_API_VERSION: '2025-02-19',
    SANITY_API_READ_TOKEN: 't',
    PREVIEW_HUB: {
      getByName: () => {
        throw new Error('unused')
      },
    },
    ...vars,
  }
  const hub = new PreviewHub({id: {name: 'drafts|v1'}, waitUntil: () => {}}, env)
  const entry = async () => {
    const response = await hub.fetch(new Request('https://hub/bench'))
    const {keys} = (await response.json()) as {keys: {local: string; mismatches: number}[]}
    return keys[0]
  }
  return {hub, entry}
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function until(check: () => Promise<boolean> | boolean, timeout = 5_000) {
  const start = performance.now()
  while (!(await check())) {
    if (performance.now() - start > timeout) throw new Error('timed out')
    await sleep(20)
  }
}

/** Longer than the hub's verification delay (750 ms). */
const VERIFY_WAIT = 1_000
const QUERY = '*[_type == "page"]{_id, title}'

describe('PreviewHub', () => {
  function setup(vars?: Partial<PreviewHubEnv>) {
    // Only `Date` is faked, so the backoff can be skipped while timers run for real.
    vi.useFakeTimers({toFake: ['Date']})
    vi.setSystemTime(1_000_000)
    const sanity = fakeSanity([{_id: 'home', _type: 'page', title: 'Home'}])
    return {sanity, ...createHub(vars)}
  }

  test('listens with the configured types left out', async () => {
    const custom = setup({PREVIEW_HUB_LISTEN_EXCLUDED_TYPES: 'formSubmission'})
    await custom.hub.query(QUERY)
    expect(custom.sanity.listenUrl?.searchParams.get('query')).toBe(
      '*[!(_type in ["formSubmission"]) && !(_id in path("_.**"))]',
    )

    const defaults = setup()
    await defaults.hub.query(QUERY)
    expect(defaults.sanity.listenUrl?.searchParams.get('query')).toBe(
      '*[!(_type in ["productVariant"]) && !(_id in path("_.**"))]',
    )
  })

  test('a distrusted query is verified again on read once its backoff has passed', async () => {
    const {sanity, hub, entry} = setup()
    sanity.failRaw = true
    await hub.query(QUERY)
    await until(async () => (await entry()).local === 'off')
    expect((await entry()).mismatches).toBe(1)

    sanity.failRaw = false
    vi.setSystemTime(1_000_000 + 4_000)
    await hub.query(QUERY)
    await sleep(VERIFY_WAIT)
    expect(await entry()).toMatchObject({local: 'off', mismatches: 1})

    vi.setSystemTime(1_000_000 + 5_000)
    await hub.query(QUERY)
    await until(async () => (await entry()).local === 'ok')
    expect((await entry()).mismatches).toBe(0)
  }, 15_000)

  test('the backoff doubles with each consecutive miss', async () => {
    const {sanity, hub, entry} = setup()
    sanity.failRaw = true
    await hub.query(QUERY)
    await until(async () => (await entry()).mismatches === 1)

    // 5 s after the first miss.
    vi.setSystemTime(1_000_000 + 5_000)
    await hub.query(QUERY)
    await until(async () => (await entry()).mismatches === 2)

    // The second miss backs off 10 s: 5 s is not enough.
    vi.setSystemTime(1_000_000 + 10_000)
    await hub.query(QUERY)
    await sleep(VERIFY_WAIT)
    expect((await entry()).mismatches).toBe(2)

    vi.setSystemTime(1_000_000 + 15_000)
    await hub.query(QUERY)
    await until(async () => (await entry()).mismatches === 3)
    expect((await entry()).local).toBe('off')
  }, 15_000)

  test('a changed Sanity result is verified again once the backoff has passed', async () => {
    const {sanity, hub, entry} = setup()
    sanity.failRaw = true
    await hub.query(QUERY)
    await until(async () => (await entry()).local === 'off')
    sanity.failRaw = false

    // Before the backoff: the refetched result changes, but the query stays distrusted.
    sanity.docs = [{_id: 'home', _type: 'page', title: 'Home 2'}]
    sanity.sendTags(['s1'])
    await until(() => sanity.queries === 2)
    await sleep(VERIFY_WAIT)
    expect(await entry()).toMatchObject({local: 'off', mismatches: 1})

    vi.setSystemTime(1_000_000 + 5_000)
    sanity.docs = [{_id: 'home', _type: 'page', title: 'Home 3'}]
    sanity.sendTags(['s1'])
    await until(async () => (await entry()).local === 'ok')
    expect((await entry()).mismatches).toBe(0)
    expect(await hub.query(QUERY)).toEqual([{_id: 'home', title: 'Home 3'}])
  }, 15_000)

  test('a result replaced mid-verification is verified again, not judged', async () => {
    const {sanity, hub, entry} = setup()
    let release!: () => void
    sanity.gate = new Promise((resolve) => (release = resolve))
    await hub.query(QUERY)
    // Verification has started and waits for the mirror's load.
    await sleep(VERIFY_WAIT)

    sanity.docs = [{_id: 'home', _type: 'page', title: 'Home 2'}]
    sanity.sendTags(['s1'])
    await until(() => sanity.queries === 2)
    await sleep(50)
    release()

    await until(async () => (await entry()).local === 'ok')
    expect((await entry()).mismatches).toBe(0)
  }, 15_000)
  test('a long poll returns the changed results and labels, like a WebSocket push', async () => {
    const {sanity, hub} = setup()
    await hub.query(QUERY, {}, 'getPage')
    const poll = async (after?: string) => {
      const url = new URL('https://hub/events')
      if (after) url.searchParams.set('after', after)
      return (await (await hub.fetch(new Request(url))).json()) as {
        cursor: string
        events: {
          keys: string[]
          results?: Record<string, unknown>
          labels?: Record<string, string[]>
        }[]
      }
    }
    const {cursor} = await poll()

    // Two changes to the same query before the tab polls again.
    sanity.docs = [{_id: 'home', _type: 'page', title: 'Home 2'}]
    sanity.sendTags(['s1'])
    await until(() => sanity.queries === 2)
    await sleep(50)
    sanity.docs = [{_id: 'home', _type: 'page', title: 'Home 3'}]
    sanity.sendTags(['s1'])
    await until(() => sanity.queries === 3)

    const {events} = await poll(cursor)
    expect(events).toHaveLength(2)
    const [key] = events[1].keys
    expect(events[0].keys).toEqual([key])
    // The current result goes on the last event naming the key; the earlier one carries none.
    expect(events[0]).toMatchObject({results: {}, labels: {}})
    expect(events[1].results).toEqual({[key]: [{_id: 'home', title: 'Home 3'}]})
    expect(events[1].labels).toEqual({[key]: ['getPage']})
  })

  describe('a refetch that Sanity answers after the mirror moved on', () => {
    /** A trusted query, then a Live event whose refetch waits on `release`. */
    async function slowRefetch() {
      const ctx = setup()
      await ctx.hub.query(QUERY)
      await until(async () => (await ctx.entry()).local === 'ok')
      let release!: () => void
      ctx.sanity.queryGate = new Promise((resolve) => (release = resolve))
      ctx.sanity.sendTags(['s1'])
      await until(() => ctx.sanity.queries === 2)
      return {...ctx, release}
    }

    test('an unsaved edit made meanwhile stays on the page', async () => {
      const {hub, sanity, release} = await slowRefetch()
      const response = await hub.fetch(
        new Request('https://hub/overlay', {
          method: 'POST',
          body: JSON.stringify({
            document: {_id: 'drafts.home', _type: 'page', title: 'Home typed'},
            seq: 1,
          }),
        }),
      )
      expect(await response.json()).toEqual({applied: true})
      await until(async () => (await hub.query<{title: string}[]>(QUERY))[0].title === 'Home typed')

      release()
      sanity.queryGate = null
      await sleep(100)
      expect(await hub.query(QUERY)).toEqual([{_id: 'home', title: 'Home typed'}])
    })

    test('a save /listen delivered first is not replaced by the older answer', async () => {
      const {hub, sanity, release} = await slowRefetch()
      // The query API still answers with the old title; /listen already has the new one.
      sanity.sendMutation({_id: 'drafts.home', _type: 'page', title: 'Home 2'})
      await until(async () => (await hub.query<{title: string}[]>(QUERY))[0].title === 'Home 2')

      release()
      sanity.queryGate = null
      await sleep(100)
      expect(await hub.query(QUERY)).toEqual([{_id: 'home', title: 'Home 2'}])

      // Once the document settles, Sanity is asked again and has the final say.
      sanity.docs = [{_id: 'home', _type: 'page', title: 'Home 2'}]
      await until(() => sanity.queries === 3, 4_000)
    }, 10_000)
  })
})
