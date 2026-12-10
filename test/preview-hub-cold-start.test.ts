/**
 * Cold start of a preview hub instance: from construction to the first query result, to a loaded
 * mirror, and to the query trusted for local evaluation (the ~50 ms path for edits). Measured
 * from outside (`/stats`, `/bench`, a fake Sanity), so the same file runs against older hub code.
 *
 * Sanity is simulated with a fixed round trip and bandwidth (below); the storage is in memory. Real
 * numbers depend on the network to Sanity and on Durable Object storage, which a test cannot
 * reproduce: these compare the work each start does, not production latency.
 * `HUB_COLD_START_REPORT=1` prints the table.
 */
import {afterAll, afterEach, describe, expect, test, vi} from 'vitest'

import {PreviewHub} from '../src/cloudflare'

/** Simulated Sanity: 80 ms per request plus 25 MB/s. */
const RTT_MS = 80
const BYTES_PER_MS = 25_000
const QUERY = '*[_type == "page" && _id == "p0"][0]{_id, title}'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

type Doc = {
  _id: string
  _type: string
  _rev: string
  _updatedAt: string
  title: string
  body: string
}

function fixture(count: number, bodyBytes: number): Doc[] {
  return Array.from({length: count}, (_, i) => ({
    _id: `p${i}`,
    _type: 'page',
    _rev: `r${i}-1`,
    _updatedAt: '2026-12-01T00:00:00Z',
    title: `Page ${i}`,
    body: 'lorem ipsum '.repeat(Math.ceil(bodyBytes / 12)).slice(0, bodyBytes),
  }))
}

/** Answers the hub's queries from precomputed JSON, so the fake costs no CPU of note. */
function simulatedSanity(initial: Doc[]) {
  let docs = initial
  let bulk = ''
  let manifest = ''
  const encoder = new TextEncoder()
  const index = () => {
    bulk = JSON.stringify({result: docs})
    manifest = JSON.stringify({result: docs.map(({_id, _rev}) => ({_id, _rev}))})
  }
  index()
  /** Requests are counted for the run whose token they carry: earlier instances live on. */
  const counters = {token: '', bytes: 0, requests: 0, kinds: {} as Record<string, number>}
  let current = false
  let queryKind = ''
  const respond = async (text: string) => {
    if (current) {
      counters.bytes += text.length
      counters.requests++
      counters.kinds[queryKind] = (counters.kinds[queryKind] ?? 0) + 1
    }
    await new Promise((resolve) => setTimeout(resolve, RTT_MS + text.length / BYTES_PER_MS))
    return new Response(text, {headers: {'content-type': 'application/json'}})
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: URL | string, init: RequestInit = {}) => {
      const url = new URL(String(input))
      const kind = url.pathname.split('/')[3]
      if (kind === 'listen' || kind === 'live') {
        let controller!: ReadableStreamDefaultController<Uint8Array>
        const body = new ReadableStream<Uint8Array>({start: (c) => void (controller = c)})
        init.signal?.addEventListener('abort', () => controller.error(new Error('aborted')))
        if (kind === 'listen') controller.enqueue(encoder.encode('event: welcome\ndata: {}\n\n'))
        return new Response(body)
      }
      const {query, params} = JSON.parse(String(init.body))
      current = new Headers(init.headers).get('authorization') === `Bearer ${counters.token}`
      queryKind = query.startsWith('*[!(')
        ? query.endsWith('{_id, _rev}')
          ? 'manifest'
          : 'bulk'
        : query === QUERY
          ? 'query'
          : 'ids'
      if (query.startsWith('*[!(')) return respond(query.endsWith('{_id, _rev}') ? manifest : bulk)
      if (query === '*[_id in $ids]') {
        const ids = new Set(params.ids as string[])
        return respond(JSON.stringify({result: docs.filter((doc) => ids.has(doc._id))}))
      }
      if (query === QUERY) {
        const doc = docs.find((d) => d._id === 'p0')
        return respond(
          JSON.stringify({result: doc && {_id: doc._id, title: doc.title}, syncTags: ['s1']}),
        )
      }
      throw new Error(`unexpected query ${query}`)
    }),
  )
  return {
    counters,
    update(next: Doc[]) {
      docs = next
      index()
    },
  }
}

/** Durable Object storage (key-value API), in memory, without limits. */
class MemoryStorage {
  data = new Map<string, unknown>()
  get sql() {
    return {databaseSize: 0}
  }
  async get(key: string) {
    return this.data.get(key)
  }
  async list(options: {prefix?: string; startAfter?: string; limit?: number}) {
    const keys = [...this.data.keys()]
      .filter((key) => key.startsWith(options.prefix ?? '') && key > (options.startAfter ?? ''))
      .sort()
      .slice(0, options.limit ?? Infinity)
    return new Map(keys.map((key) => [key, this.data.get(key)]))
  }
  async put(entries: Record<string, unknown>) {
    for (const [key, value] of Object.entries(entries)) this.data.set(key, value)
  }
  async delete(keys: string[]) {
    for (const key of keys) this.data.delete(key)
    return keys.length
  }
  async deleteAll() {
    this.data.clear()
  }
  async setAlarm() {}
  async deleteAlarm() {}
}

let runs = 0

interface Run {
  firstResultMs: number
  mirrorReadyMs: number
  trustedMs: number
  sanityBytes: number
  sanityRequests: number
  /** Sanity requests by kind: bulk load, `_rev` manifest, fetch by ID, the page's query. */
  requests: string
}

async function coldStart(
  sanity: ReturnType<typeof simulatedSanity>,
  storage: MemoryStorage,
  vars: Record<string, string> = {},
): Promise<{run: Run; hub: PreviewHub}> {
  sanity.counters.bytes = 0
  sanity.counters.requests = 0
  sanity.counters.kinds = {}
  sanity.counters.token = `t${++runs}`
  const env = {
    CF_VERSION_METADATA: {id: 'v1'},
    SANITY_PROJECT_ID: 'p',
    SANITY_DATASET: 'ds',
    SANITY_API_VERSION: '2025-02-19',
    SANITY_API_READ_TOKEN: sanity.counters.token,
    PREVIEW_HUB: {getByName: () => ({fetch: async () => new Response()})},
    ...vars,
  }
  const started = performance.now()
  const hub = new PreviewHub({id: {name: 'drafts'}, waitUntil: () => {}, storage} as never, env)
  await hub.query(QUERY)
  const firstResultMs = performance.now() - started
  const stats = async () =>
    (await (await hub.fetch(new Request('https://hub/stats'))).json()) as any
  let mirrorReadyMs = 0
  let trustedMs = 0
  while (performance.now() - started < 30_000) {
    if (!mirrorReadyMs && (await stats()).mirrorState === 'loaded') {
      mirrorReadyMs = performance.now() - started
    }
    const bench = (await (await hub.fetch(new Request('https://hub/bench'))).json()) as any
    if (bench.keys?.[0]?.local === 'ok') {
      trustedMs = performance.now() - started
      break
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  return {
    hub,
    run: {
      firstResultMs: Math.round(firstResultMs),
      mirrorReadyMs: Math.round(mirrorReadyMs),
      trustedMs: Math.round(trustedMs),
      sanityBytes: sanity.counters.bytes,
      sanityRequests: sanity.counters.requests,
      requests: Object.entries(sanity.counters.kinds)
        .map(([kind, n]) => `${kind} ${n}`)
        .join(', '),
    },
  }
}

/** Let the store finish writing (it flushes 2 s after a change). */
async function settle(hub: PreviewHub) {
  for (let i = 0; i < 200; i++) {
    const {persistence} = (await (await hub.fetch(new Request('https://hub/stats'))).json()) as any
    if (!persistence || (persistence.status !== 'empty' && persistence.pending === 0)) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

const report: Record<string, Run> = {}

describe.each([
  {name: 'small', count: 50, bodyBytes: 400},
  {name: 'large', count: 10_000, bodyBytes: 1_100},
])('cold start, $name dataset', ({name, count, bodyBytes}) => {
  test('memory only, then restarts from storage', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const docs = fixture(count, bodyBytes)
    const sanity = simulatedSanity(docs)

    const off = await coldStart(sanity, new MemoryStorage(), {PREVIEW_HUB_PERSIST: 'off'})
    report[`${name}: memory only (PREVIEW_HUB_PERSIST=off)`] = off.run

    const storage = new MemoryStorage()
    const first = await coldStart(sanity, storage)
    report[`${name}: first start, saving`] = first.run
    await settle(first.hub)

    const restart = await coldStart(sanity, storage)
    report[`${name}: restart, nothing changed`] = restart.run

    // 1% of the documents changed while no instance ran.
    sanity.update(
      docs.map((doc, i) => (i % 100 === 1 ? {...doc, _rev: `${doc._rev}x`, title: 'new'} : doc)),
    )
    const changed = await coldStart(sanity, storage)
    report[`${name}: restart, 1% changed`] = changed.run

    if (name === 'large') {
      // The restart downloads the `_rev` list, not the dataset.
      expect(restart.run.sanityBytes).toBeLessThan(off.run.sanityBytes / 5)
      expect(changed.run.sanityBytes).toBeLessThan(off.run.sanityBytes / 5)
    }
    for (const run of [off.run, first.run, restart.run, changed.run]) {
      expect(run.trustedMs).toBeGreaterThan(0)
    }
  }, 120_000)
})

afterAll(() => {
  if (process.env.HUB_COLD_START_REPORT) console.table(report)
})
