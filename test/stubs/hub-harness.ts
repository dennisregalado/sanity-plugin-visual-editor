/** Test harness for the preview hub: a fake Sanity API, a hub instance and a fake WebSocket. */
import {serialize} from 'node:v8'

import {evaluate, parse} from 'groq-js'
import {vi} from 'vitest'

import {PreviewHub, type PreviewHubEnv} from '../../src/cloudflare'
import type {HubStorage} from '../../src/cloudflare/store'

export type Doc = {_id: string; _type: string; [field: string]: unknown}

export async function runGroq(docs: Doc[], query: string, params: Record<string, unknown> = {}) {
  return (await evaluate(parse(query, {params}), {dataset: docs, params})).get()
}

/** A fake Sanity API: query (raw and perspective), `/listen` and Live Content API streams. */
export function fakeSanity(docs: Doc[]) {
  const encoder = new TextEncoder()
  const sanity = {
    docs,
    /** Fail the mirror's bulk load (raw query) while true. */
    failRaw: false,
    /** Hold the mirror's bulk load until resolved. */
    gate: null as Promise<void> | null,
    /** Perspective (non-raw) queries answered. */
    queries: 0,
    /** Perspective queries in flight now, and the most at once. */
    inflight: 0,
    maxInflight: 0,
    /** Hold perspective queries until resolved (a slow Sanity answer). */
    queryGate: null as Promise<void> | null,
    /** Answer a perspective query with this instead (`n` counts from 1); `undefined`: as usual. */
    respond: null as ((n: number) => Response | undefined) | null,
    listenUrl: null as URL | null,
    listen: null as ReadableStreamDefaultController<Uint8Array> | null,
    /** Connections opened per stream. */
    connects: {listen: 0, live: 0},
    /** Raw (mirror) queries: the bulk load, `{_id, _rev}` manifests and fetches by ID. */
    raw: {bulk: 0, manifest: 0, ids: 0},
    /** Send `welcome` when `/listen` connects, as Sanity does. */
    welcome: true,
    /** When each stream connection opened (`performance.now()`). */
    connectedAt: {listen: [] as number[], live: [] as number[]},
    /** A `/listen` mutation with its result: a save the mirror sees before the query API. */
    sendMutation(doc: Doc) {
      sanity.listen!.enqueue(
        encoder.encode(
          `event: mutation\ndata: ${JSON.stringify({documentId: doc._id, transition: 'update', result: doc, timestamp: doc._updatedAt})}\n\n`,
        ),
      )
    },
    /** A `/listen` deletion. */
    sendDelete(id: string, timestamp?: string) {
      sanity.listen!.enqueue(
        encoder.encode(
          `event: mutation\ndata: ${JSON.stringify({documentId: id, transition: 'disappear', timestamp})}\n\n`,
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
    /** Raw bytes on a stream (a keepalive comment, a malformed event). */
    sendRaw(stream: 'listen' | 'live', text: string) {
      sanity[stream]!.enqueue(encoder.encode(text))
    },
    /** End a stream cleanly, as Sanity does after ~4 h on `/listen`. */
    close(stream: 'listen' | 'live') {
      sanity[stream]!.close()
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
        const name = kind === 'listen' ? 'listen' : 'live'
        sanity.connects[name]++
        sanity.connectedAt[name].push(performance.now())
        if (kind === 'listen') {
          sanity.listenUrl = url
          sanity.listen = controller
          if (sanity.welcome) controller.enqueue(encoder.encode('event: welcome\ndata: {}\n\n'))
        } else sanity.live = controller
        return new Response(body)
      }
      const {query, params} = JSON.parse(String(init.body))
      if (url.searchParams.get('perspective') === 'raw') {
        if (query.startsWith('*[!(')) {
          sanity.raw[query.endsWith('{_id, _rev}') ? 'manifest' : 'bulk']++
          if (sanity.failRaw) return new Response('boom', {status: 500})
          await sanity.gate
        } else if (query === '*[_id in $ids]' && Array.isArray(params?.ids) && params.ids.length) {
          if (!params.ids.every((id: string) => typeof id === 'string')) throw new Error('ids')
          sanity.raw.ids++
        }
      } else {
        const n = ++sanity.queries
        sanity.inflight++
        sanity.maxInflight = Math.max(sanity.maxInflight, sanity.inflight)
        try {
          await sanity.queryGate
          const override = sanity.respond?.(n)
          if (override) return override
        } finally {
          sanity.inflight--
        }
      }
      // Only published documents, so every perspective sees the same documents.
      return Response.json({result: await runGroq(sanity.docs, query, params), syncTags: ['s1']})
    }),
  )
  return sanity
}

export function hubEnv(vars: Partial<PreviewHubEnv> = {}): PreviewHubEnv {
  return {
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
}

/**
 * Create a hub instance. Pass the `storage` of an earlier one to start as a new instance after an
 * eviction or a deploy would (its memory gone, its storage kept).
 */
export function createHub(
  vars: Partial<PreviewHubEnv> = {},
  {storage = new FakeStorage(), name = 'drafts'}: {storage?: FakeStorage; name?: string} = {},
) {
  const hub = new PreviewHub({id: {name}, waitUntil: () => {}, storage}, hubEnv(vars))
  const entry = async () => {
    const response = await hub.fetch(new Request('https://hub/bench'))
    const {keys} = (await response.json()) as {keys: {local: string; mismatches: number}[]}
    return keys[0]
  }
  const stats = async () =>
    (await (await hub.fetch(new Request('https://hub/stats'))).json()) as Record<string, any>
  return {hub, entry, stats, storage}
}

/** The size Durable Object storage checks: the value's V8 (structured clone) serialization. */
function storedBytes(value: unknown): number {
  return serialize(value).length
}

/**
 * Durable Object storage (the key-value API) in memory, with the documented limits (Cloudflare,
 * 2026-12): 128 keys per `put`/`delete`; SQLite-backed, key and value together at most 8 MB;
 * key-value-backed, keys at most 2,048 bytes and values 131,072. An oversized `put` throws a
 * `RangeError` before anything is written. Values are structured-cloned, as stored values are.
 */
export class FakeStorage implements HubStorage {
  readonly data = new Map<string, unknown>()
  alarm: number | null = null
  rowsRead = 0
  rowsWritten = 0
  /** Make every read, or every write, reject. */
  failReads = false
  failWrites = false
  /** `put` calls made with `allowUnconfirmed` (every write should be). */
  unconfirmed = 0
  confirmed = 0
  readonly backend: 'sqlite' | 'kv'

  constructor(backend: 'sqlite' | 'kv' = 'sqlite') {
    this.backend = backend
  }

  get sql(): {databaseSize: number} {
    if (this.backend === 'kv') throw new Error('SQL is not enabled for this Durable Object class.')
    return {databaseSize: 4096}
  }

  #read() {
    if (this.failReads) throw new Error('storage read failed')
  }

  #write(options?: {allowUnconfirmed?: boolean}) {
    if (this.failWrites) throw new Error('storage write failed')
    if (options?.allowUnconfirmed) this.unconfirmed++
    else this.confirmed++
  }

  async get<T>(key: string): Promise<T | undefined> {
    this.#read()
    this.rowsRead++
    return structuredClone(this.data.get(key)) as T | undefined
  }

  async list<T>(options: {prefix?: string; startAfter?: string; limit?: number}) {
    this.#read()
    const keys = [...this.data.keys()]
      .filter((key) => !options.prefix || key.startsWith(options.prefix))
      .filter((key) => options.startAfter === undefined || key > options.startAfter)
      .sort()
      .slice(0, options.limit ?? Infinity)
    this.rowsRead += keys.length
    return new Map(keys.map((key) => [key, structuredClone(this.data.get(key)) as T]))
  }

  async put(entries: Record<string, unknown>, options?: {allowUnconfirmed?: boolean}) {
    this.#write(options)
    const keys = Object.keys(entries)
    if (keys.length > 128) throw new RangeError('Maximum number of keys in a put is 128')
    for (const key of keys) {
      const keyBytes = new TextEncoder().encode(key).length
      const valueBytes = storedBytes(entries[key])
      if (this.backend === 'sqlite' && keyBytes + valueBytes > 8_000_000) {
        throw new RangeError('Key and value combined cannot exceed 8 MB')
      }
      if (this.backend === 'kv' && keyBytes > 2_048) throw new RangeError('Keys too long')
      if (this.backend === 'kv' && valueBytes > 131_072) {
        throw new RangeError('Values cannot be larger than 131072 bytes.')
      }
    }
    for (const key of keys) this.data.set(key, structuredClone(entries[key]))
    this.rowsWritten += keys.length
  }

  async delete(keys: string[], options?: {allowUnconfirmed?: boolean}) {
    this.#write(options)
    if (keys.length > 128) throw new RangeError('Maximum number of keys in a delete is 128')
    let deleted = 0
    for (const key of keys) if (this.data.delete(key)) deleted++
    this.rowsWritten += keys.length
    return deleted
  }

  async deleteAll(options?: {allowUnconfirmed?: boolean}) {
    this.#write(options)
    this.data.clear()
    // Compatibility date 2026-02-24 or later: the alarm goes too.
    this.alarm = null
  }

  async setAlarm(time: number, options?: {allowUnconfirmed?: boolean}) {
    this.#write(options)
    this.alarm = time
    this.rowsWritten++
  }

  async deleteAlarm(options?: {allowUnconfirmed?: boolean}) {
    this.#write(options)
    this.alarm = null
  }

  /** Saved document IDs. */
  docIds(): string[] {
    return [...this.data.keys()].filter((key) => key.startsWith('d:')).map((key) => key.slice(2))
  }
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export async function until(check: () => Promise<boolean> | boolean, timeout = 5_000) {
  const start = performance.now()
  while (!(await check())) {
    if (performance.now() - start > timeout) throw new Error('timed out')
    await sleep(20)
  }
}

/** The server end of a fake WebSocket pair: records what the hub sends, and its close. */
export class FakeSocket {
  sent: string[] = []
  closed: {code?: number; reason?: string} | null = null
  #listeners = new Map<string, ((event: {data?: unknown}) => void)[]>()
  accept() {}
  send(data: string) {
    if (this.closed) throw new Error('closed')
    this.sent.push(data)
  }
  close(code?: number, reason?: string) {
    if (this.closed) return
    this.closed = {code, reason}
    this.emit('close')
  }
  addEventListener(type: string, listener: (event: {data?: unknown}) => void) {
    this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener])
  }
  emit(type: string, data?: unknown) {
    for (const listener of this.#listeners.get(type) ?? []) listener({data})
  }
  /** The JSON messages sent, pings' `pong` left out. */
  messages<T = any>(): T[] {
    return this.sent.filter((data) => data !== 'pong').map((data) => JSON.parse(data) as T)
  }
}

/**
 * Stub `WebSocketPair`, and `Response` so it accepts a `101` (Node's does not). Returns the server
 * sockets the hub accepts, in order.
 */
export function stubWebSockets(): FakeSocket[] {
  const servers: FakeSocket[] = []
  vi.stubGlobal(
    'WebSocketPair',
    class {
      0 = new FakeSocket()
      1: FakeSocket
      constructor() {
        this[1] = new FakeSocket()
        servers.push(this[1])
      }
    },
  )
  const NodeResponse = Response
  vi.stubGlobal(
    'Response',
    class extends NodeResponse {
      constructor(body?: BodyInit | null, init?: ResponseInit & {webSocket?: unknown}) {
        if (init?.status === 101) {
          super(null, {status: 200})
          Object.defineProperty(this, 'status', {value: 101})
        } else super(body, init)
      }
    },
  )
  return servers
}

/** Open a tab's socket on the hub, from `after` when given. */
export async function openSocket(hub: PreviewHub, servers: FakeSocket[], after?: string) {
  const url = new URL('https://hub/socket')
  if (after) url.searchParams.set('after', after)
  const response = await hub.fetch(new Request(url, {headers: {upgrade: 'websocket'}}))
  if (response.status !== 101) throw new Error(`socket: HTTP ${response.status}`)
  return servers[servers.length - 1]
}

/** Long poll the hub's events from `after`. */
export async function poll(hub: PreviewHub, after?: string) {
  const url = new URL('https://hub/events')
  if (after) url.searchParams.set('after', after)
  return (await (await hub.fetch(new Request(url))).json()) as {
    cursor: string
    reset?: boolean
    notice?: string
    events: {
      keys: string[]
      results?: Record<string, unknown>
      labels?: Record<string, string[]>
    }[]
  }
}
