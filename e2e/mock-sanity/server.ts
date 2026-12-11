/**
 * A local stand-in for the parts of Sanity's HTTP API the examples' servers call, so the browser
 * suite runs offline, with no project and no token. The examples point their Sanity client at it
 * with `SANITY_API_HOST` (`apiHost` + `useProjectHostname: false`).
 *
 * - `GET|POST /v<version>/data/query/<dataset>`: GROQ through `groq-js`, over the fixture dataset,
 *   in the requested perspective (`raw`, `published`, `drafts`, or a release stack).
 * - `GET /v<version>/data/live/events/<dataset>`: a Live Content API stream. It says welcome, and
 *   then, only after a `POST /__e2e/mutate`, a sync tag event {@link LIVE_DELAY_MS} later.
 * - `GET /v<version>/data/listen/<dataset>`: a `/listen` stream (for the preview hub), with each
 *   mutation's result {@link LISTEN_DELAY_MS} after the write.
 * - `POST /__e2e/mutate` `{document}` or `{delete: id}`: a saved write (the benchmark's Studio
 *   autosave). `POST /__e2e/reset` reverts every write to the fixtures (announced like a write).
 * - `GET /__e2e/health`: readiness for Playwright's `webServer`.
 *
 * `MOCK_SANITY_LATENCY_MS` delays every query answer (default 0), as the network to Sanity would,
 * `MOCK_SANITY_EXTRA_DOCS` adds filler documents, and `MOCK_SANITY_SYNC_TAGS=1` tags every result, so a Live event refetches it (the benchmark).
 *
 * Anything else is a 404 that is also logged, so a new call from the library shows up in the
 * output instead of hanging. Run with `node e2e/mock-sanity/server.ts` (Node strips the types).
 */
import {createServer, type IncomingMessage, type ServerResponse} from 'node:http'

import {evaluate, parse} from 'groq-js'

import {documents} from '../fixtures/dataset.ts'

type Doc = {_id: string; _type: string; [key: string]: unknown}

const PORT = Number(process.env.MOCK_SANITY_PORT ?? 4310)
/** Delay before each query answer: the round trip to Sanity (benchmark only; default none). */
const LATENCY_MS = Number(process.env.MOCK_SANITY_LATENCY_MS ?? 0)
/**
 * `MOCK_SANITY_EXTRA_DOCS=<n>` adds `n` filler documents (~1.5 KB each) that no page reads, so the
 * preview hub's mirror has a realistic amount to load (the benchmark).
 */
const EXTRA_DOCS = Number(process.env.MOCK_SANITY_EXTRA_DOCS ?? 0)
const filler: Doc[] = Array.from({length: EXTRA_DOCS}, (_, i) => ({
  _id: `filler-${i}`,
  _type: 'article',
  _rev: 'e2e',
  _createdAt: '2026-01-01T00:00:00Z',
  _updatedAt: '2026-01-01T00:00:00Z',
  title: `Article ${i}`,
  body: [
    {_key: 'b', _type: 'block', children: [{_key: 's', _type: 'span', text: 'x'.repeat(1_200)}]},
  ],
}))
/** `MOCK_SANITY_SYNC_TAGS=1` (the benchmark): results carry a sync tag, for the Live events. */
const SYNC_TAGS = process.env.MOCK_SANITY_SYNC_TAGS === '1'
/** `/listen` reports a write about this long after it, as Sanity does (~50 ms). */
const LISTEN_DELAY_MS = 50
/** The Live Content API reports a write about a second after it (tested on Sanity, 2026-11). */
const LIVE_DELAY_MS = 1_000

/** Saved writes on top of the fixtures (`null`: deleted), from `POST /__e2e/mutate`. */
const writes = new Map<string, Doc | null>()
/** Open `/listen` and Live Content API streams. */
const listeners = new Set<ServerResponse>()
const live = new Set<ServerResponse>()
let liveId = 0

/** The fixtures with the saved writes applied. */
function allDocuments(): Doc[] {
  const docs = [...(documents() as Doc[]), ...filler].filter((doc) => !writes.has(doc._id))
  for (const doc of writes.values()) if (doc) docs.push(doc)
  return docs
}

/** The ID a version belongs to: `drafts.x` and `versions.r1.x` are both versions of `x`. */
function baseId(id: string) {
  if (id.startsWith('drafts.')) return id.slice('drafts.'.length)
  const version = /^versions\.[^.]+\.(.+)$/.exec(id)
  return version ? version[1] : id
}

function isVersion(id: string) {
  return id.startsWith('drafts.') || id.startsWith('versions.')
}

/**
 * The documents a query sees in a perspective, as the Content Lake applies it: for each document,
 * the first version found along the stack (then the published one), returned under the published
 * ID with `_originalId` naming the version.
 */
function inPerspective(all: Doc[], perspective: string | undefined): Doc[] {
  if (perspective === 'raw') return all
  const layers =
    !perspective || perspective === 'published'
      ? []
      : perspective === 'drafts' || perspective === 'previewDrafts'
        ? ['drafts']
        : perspective.split(',')
  const byId = new Map(all.map((document) => [document._id, document]))
  const bases = [...new Set(all.map((document) => baseId(document._id)))]
  const result: Doc[] = []
  for (const id of bases) {
    const candidates = [
      ...layers.map((layer) => (layer === 'drafts' ? `drafts.${id}` : `versions.${layer}.${id}`)),
      id,
    ]
    const found = candidates.map((candidate) => byId.get(candidate)).find(Boolean)
    if (!found) continue
    if (isVersion(found._id)) result.push({...found, _id: id, _originalId: found._id})
    else result.push(found)
  }
  return result
}

function cors(request: IncomingMessage, response: ServerResponse) {
  const origin = request.headers.origin
  if (origin) {
    response.setHeader('access-control-allow-origin', origin)
    response.setHeader('access-control-allow-credentials', 'true')
    response.setHeader('vary', 'origin')
  }
}

function send(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, {'content-type': 'application/json; charset=utf-8'})
  response.end(JSON.stringify(body))
}

async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

async function query(request: IncomingMessage, response: ServerResponse, url: URL) {
  let text = url.searchParams.get('query') ?? ''
  const params: Record<string, unknown> = {}
  for (const [key, value] of url.searchParams) {
    if (key.startsWith('$')) params[key.slice(1)] = JSON.parse(value)
  }
  if (request.method === 'POST') {
    const body = JSON.parse((await readBody(request)) || '{}') as {
      query?: string
      params?: Record<string, unknown>
    }
    text = body.query ?? text
    Object.assign(params, body.params)
  }
  const perspective = url.searchParams.get('perspective') ?? undefined
  try {
    const tree = parse(text, {params})
    const value = await evaluate(tree, {
      dataset: inPerspective(allDocuments(), perspective),
      params,
    })
    const result = await value.get()
    // The round trip, plus transfer time at ~5 MB/s for large answers (the mirror's bulk load).
    const delay = LATENCY_MS && LATENCY_MS + Math.round(JSON.stringify(result).length / 5_000)
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
    // For the benchmark, every result carries one sync tag, so a Live event names them all.
    send(response, 200, {query: text, result, ms: 1, syncTags: SYNC_TAGS ? ['s1'] : []})
  } catch (error) {
    console.error('[mock-sanity] query failed', {text, perspective, error})
    send(response, 400, {error: {description: String(error), type: 'queryParseError'}})
  }
}

function stream(response: ServerResponse, clients: Set<ServerResponse>) {
  response.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  })
  response.write('event: welcome\ndata: {}\n\n')
  clients.add(response)
  const keepAlive = setInterval(() => response.write(': keep-alive\n\n'), 15_000)
  response.on('close', () => {
    clearInterval(keepAlive)
    clients.delete(response)
  })
}

/** Report a write as Sanity does: `/listen` at once (almost), the Live Content API a second later. */
function announce(id: string, doc: Doc | null, at: Date) {
  const mutation = JSON.stringify({
    documentId: id,
    transition: doc ? 'update' : 'disappear',
    ...(doc ? {result: doc} : {}),
    timestamp: at.toISOString(),
  })
  setTimeout(() => {
    for (const client of listeners) client.write(`event: mutation\ndata: ${mutation}\n\n`)
  }, LISTEN_DELAY_MS)
  setTimeout(() => {
    liveId += 1
    for (const client of live) client.write(`id: ${liveId}\ndata: {"tags":["s1"]}\n\n`)
  }, LIVE_DELAY_MS)
}

/** A saved write (the benchmark's Studio autosave). */
async function mutate(request: IncomingMessage, response: ServerResponse) {
  const body = JSON.parse((await readBody(request)) || '{}') as {document?: Doc; delete?: string}
  const id = body.document?._id ?? body.delete
  if (!id) return send(response, 400, {error: 'document or delete'})
  const at = new Date()
  const doc = body.document
    ? {...body.document, _rev: `rev-${at.getTime()}`, _updatedAt: at.toISOString()}
    : null
  writes.set(id, doc)
  announce(id, doc, at)
  send(response, 200, {ok: true, rev: doc?._rev ?? null})
}

/** Drop every write, announced as writes back to the fixtures. */
function reset(response: ServerResponse) {
  const at = new Date()
  const ids = [...writes.keys()]
  writes.clear()
  const docs = new Map(allDocuments().map((doc) => [doc._id, doc]))
  for (const id of ids) announce(id, docs.get(id) ?? null, at)
  send(response, 200, {ok: true})
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost')
  cors(request, response)
  if (request.method === 'OPTIONS') {
    response.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS')
    response.setHeader(
      'access-control-allow-headers',
      String(request.headers['access-control-request-headers'] ?? '*'),
    )
    response.writeHead(204).end()
    return
  }
  if (url.pathname === '/__e2e/health') return send(response, 200, {ok: true})
  if (/^\/v[\w-]+\/data\/query\/[\w-]+$/.test(url.pathname)) return query(request, response, url)
  if (/^\/v[\w-]+\/data\/live\/events\/[\w-]+$/.test(url.pathname)) return stream(response, live)
  if (/^\/v[\w-]+\/data\/listen\/[\w-]+$/.test(url.pathname)) return stream(response, listeners)
  if (url.pathname === '/__e2e/mutate' && request.method === 'POST')
    return mutate(request, response)
  if (url.pathname === '/__e2e/reset' && request.method === 'POST') return reset(response)
  if (/^\/v[\w-]+\/users\/me$/.test(url.pathname)) return send(response, 401, {})
  console.error(`[mock-sanity] unhandled ${request.method} ${url.pathname}${url.search}`)
  send(response, 404, {error: 'Not handled by the e2e mock'})
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[mock-sanity] listening on http://127.0.0.1:${PORT}`)
})
