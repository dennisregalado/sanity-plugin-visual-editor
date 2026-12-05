/** Test harness for the preview hub: a fake Sanity API, a hub instance and a fake WebSocket. */
import {evaluate, parse} from 'groq-js'
import {vi} from 'vitest'

import {PreviewHub, type PreviewHubEnv} from '../../src/cloudflare'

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
    /** When each stream connection opened (`performance.now()`). */
    connectedAt: {listen: [] as number[], live: [] as number[]},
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

export function createHub(vars: Partial<PreviewHubEnv> = {}) {
  const hub = new PreviewHub({id: {name: 'drafts|v1'}, waitUntil: () => {}}, hubEnv(vars))
  const entry = async () => {
    const response = await hub.fetch(new Request('https://hub/bench'))
    const {keys} = (await response.json()) as {keys: {local: string; mismatches: number}[]}
    return keys[0]
  }
  const stats = async () =>
    (await (await hub.fetch(new Request('https://hub/stats'))).json()) as Record<string, any>
  return {hub, entry, stats}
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
    events: {
      keys: string[]
      results?: Record<string, unknown>
      labels?: Record<string, string[]>
    }[]
  }
}
