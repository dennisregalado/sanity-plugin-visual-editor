/**
 * A local stand-in for the parts of Sanity's HTTP API the examples' servers call, so the browser
 * suite runs offline, with no project and no token. The examples point their Sanity client at it
 * with `SANITY_API_HOST` (`apiHost` + `useProjectHostname: false`).
 *
 * - `GET|POST /v<version>/data/query/<dataset>`: GROQ through `groq-js`, over the fixture dataset,
 *   in the requested perspective (`raw`, `published`, `drafts`, or a release stack).
 * - `GET /v<version>/data/live/events/<dataset>`: a Live Content API stream that only says welcome.
 * - `GET /__e2e/health`: readiness for Playwright's `webServer`.
 *
 * Anything else is a 404 that is also logged, so a new call from the library shows up in the
 * output instead of hanging. Run with `node e2e/mock-sanity/server.ts` (Node strips the types).
 */
import {createServer, type IncomingMessage, type ServerResponse} from 'node:http'

import {evaluate, parse} from 'groq-js'

import {documents} from '../fixtures/dataset.ts'

type Doc = {_id: string; _type: string; [key: string]: unknown}

const PORT = Number(process.env.MOCK_SANITY_PORT ?? 4310)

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
      dataset: inPerspective(documents() as Doc[], perspective),
      params,
    })
    send(response, 200, {query: text, result: await value.get(), ms: 1, syncTags: []})
  } catch (error) {
    console.error('[mock-sanity] query failed', {text, perspective, error})
    send(response, 400, {error: {description: String(error), type: 'queryParseError'}})
  }
}

function liveEvents(response: ServerResponse) {
  response.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  })
  response.write('event: welcome\ndata: {}\n\n')
  const keepAlive = setInterval(() => response.write(': keep-alive\n\n'), 15_000)
  response.on('close', () => clearInterval(keepAlive))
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
  if (/^\/v[\w-]+\/data\/live\/events\/[\w-]+$/.test(url.pathname)) return liveEvents(response)
  if (/^\/v[\w-]+\/users\/me$/.test(url.pathname)) return send(response, 401, {})
  console.error(`[mock-sanity] unhandled ${request.method} ${url.pathname}${url.search}`)
  send(response, 404, {error: 'Not handled by the e2e mock'})
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[mock-sanity] listening on http://127.0.0.1:${PORT}`)
})
