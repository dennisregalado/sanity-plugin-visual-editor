/**
 * Client for the Cloudflare realtime preview hub Worker/DO, plus signed HMAC session tokens for
 * the Studio live-edit endpoints (`/api/preview/live-edit*`).
 */

const HUB_ORIGIN = 'https://preview-hub.internal'
/** Must match `PERSPECTIVE_HEADER` in the preview hub worker. */
const PERSPECTIVE_HEADER = 'x-preview-perspective'
/** Must match `LIVE_EDIT_HEADER` in the preview hub worker. */
const LIVE_EDIT_HEADER = 'x-live-edit'
/** Must match `PREVIEW_HUB_SECRET_HEADER` in the preview hub worker. */
const SECRET_HEADER = 'x-preview-hub-secret'
/** `query()` and `overlay()` give up after this long by default. */
export const PREVIEW_HUB_TIMEOUT_MS = 10_000
/** Reads sent to the hub in one request at most; more go in further requests. */
export const PREVIEW_HUB_MAX_BATCH = 50

/**
 * Why a call to the preview hub failed: `timeout` (no answer within the timeout), `http` (the hub
 * answered with an error status, `status`; 401 when the shared secret does not match) or
 * `network` (the service binding failed, or the answer was not JSON). A site can catch it and read
 * from Sanity directly instead.
 */
export class PreviewHubError extends Error {
  readonly code: 'timeout' | 'http' | 'network'
  readonly status?: number
  constructor(
    message: string,
    code: 'timeout' | 'http' | 'network',
    options: {status?: number; cause?: unknown} = {},
  ) {
    super(message, {cause: options.cause})
    this.name = 'PreviewHubError'
    this.code = code
    this.status = options.status
  }
}

export interface PreviewHubClientOptions {
  /**
   * The hub Worker's `PREVIEW_HUB_SECRET`, sent on every call. A function is called for each
   * call, so it can read a per-request environment; returning `undefined` sends none.
   */
  secret?: string | (() => string | undefined)
  /**
   * Milliseconds before `query()` and `overlay()` give up with a {@link PreviewHubError}
   * (`code: 'timeout'`). Default {@link PREVIEW_HUB_TIMEOUT_MS}.
   */
  timeoutMs?: number
}

/** Minimal Cloudflare Worker `Fetcher` shape (no `@cloudflare/workers-types` required). */
export type PreviewHubFetcher = {
  fetch(input: string | Request, init?: RequestInit): Promise<Response>
}

/** Minimal Sanity client shape for reading the active perspective. */
export type PreviewHubClientLike = {
  config(): {perspective?: unknown}
}

/** The preview hub instance for one perspective. */
export interface PreviewHub {
  /**
   * `label` names the remote query reading it; the hub echoes it in events. Reads made in the same
   * moment on the same hub (`Promise.all`) go to the hub in one request: each request is a round
   * trip to its Durable Object, which is often in another location than the site's Worker.
   */
  query<T = unknown>(query: string, params?: Record<string, unknown>, label?: string): Promise<T>
  /** Debug: forward a GET to the hub (`/stats`, `/bench`). */
  debug(pathAndSearch: string): Promise<Response>
  /** Forward a long poll for invalidations (`?after=<cursor>`) to the hub. */
  events(search: string, signal: AbortSignal): Promise<Response>
  /**
   * Open a WebSocket to the hub for invalidations (`?after=<cursor>`). The `101` response carries
   * the socket; return it to the browser as it is.
   */
  socket(search: string): Promise<Response>
  /**
   * Open a WebSocket on which the Studio sends unsaved edits (`{ document, seq }`). Call only
   * after checking the editor's live-edit session.
   */
  editSocket(): Promise<Response>
  /** Show an unsaved Studio edit. Returns whether the hub applied it. */
  overlay(document: {_id: string; _type?: string}, seq: number): Promise<boolean>
}

/**
 * POST JSON to the hub and read the JSON answer within `timeoutMs`. Every failure is a
 * {@link PreviewHubError}.
 */
async function callHub<T>(
  service: PreviewHubFetcher,
  path: string,
  headers: Record<string, string>,
  body: unknown,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new PreviewHubError(`Preview hub: no answer within ${timeoutMs} ms`, 'timeout'))
    }, timeoutMs)
  })
  const call = (async () => {
    let response: Response
    try {
      response = await service.fetch(`${HUB_ORIGIN}${path}`, {
        method: 'POST',
        headers: {'content-type': 'application/json', ...headers},
        body: JSON.stringify(body),
        signal: controller.signal,
      })
    } catch (error) {
      throw new PreviewHubError(`Preview hub: ${String(error)}`, 'network', {cause: error})
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new PreviewHubError(
        `Preview hub: HTTP ${response.status} ${text.slice(0, 500)}`.trim(),
        'http',
        {status: response.status},
      )
    }
    try {
      return (await response.json()) as T
    } catch (error) {
      throw new PreviewHubError('Preview hub: invalid JSON answer', 'network', {cause: error})
    }
  })()
  try {
    return await Promise.race([call, timeout])
  } finally {
    clearTimeout(timer)
    // The losing promise's rejection is handled here, so it is never reported as unhandled.
    call.catch(() => {})
  }
}

/**
 * Wraps a Cloudflare service binding (`env.PREVIEW_HUB`) into typed `previewHub(client)` and
 * `hubFor(name)` helpers. `options.secret` is sent on every call when the hub Worker sets
 * `PREVIEW_HUB_SECRET`; `query()` and `overlay()` throw {@link PreviewHubError}.
 */
export function createPreviewHubClient(
  getService: () => PreviewHubFetcher | undefined,
  options: PreviewHubClientOptions = {},
) {
  const timeoutMs = options.timeoutMs ?? PREVIEW_HUB_TIMEOUT_MS
  /** The hub Worker predates `/queries` (answered 404): read one query per request. */
  let singleReads = false

  function hubFor(name: string): PreviewHub | null {
    const service = getService()
    if (!service) return null
    // `raw` and `published` are not preview perspectives; never give them a hub.
    if (name === 'raw' || name === 'published') return null

    /** The perspective and, when configured, the shared secret, plus `extra`. */
    const headers = (extra: Record<string, string> = {}): Record<string, string> => {
      const secret = typeof options.secret === 'function' ? options.secret() : options.secret
      return {...extra, [PERSPECTIVE_HEADER]: name, ...(secret ? {[SECRET_HEADER]: secret} : {})}
    }

    type Read = {
      query: string
      params: Record<string, unknown>
      label?: string
      resolve(result: unknown): void
      reject(error: unknown): void
    }
    /** Reads waiting for the next send (the end of this moment). */
    let batch: Read[] | null = null

    const readOne = (read: Read) =>
      callHub<{result: unknown}>(
        service,
        '/query',
        headers(),
        {query: read.query, params: read.params, label: read.label},
        timeoutMs,
      ).then(({result}) => read.resolve(result), read.reject)

    async function readMany(reads: Read[]) {
      let answer: {results: ({result: unknown} | {error: string; status?: number})[]}
      try {
        answer = await callHub(
          service!,
          '/queries',
          headers(),
          {queries: reads.map(({query, params, label}) => ({query, params, label}))},
          timeoutMs,
        )
      } catch (error) {
        if (error instanceof PreviewHubError && error.status === 404) {
          singleReads = true
          await Promise.all(reads.map(readOne))
        } else {
          for (const read of reads) read.reject(error)
        }
        return
      }
      reads.forEach((read, index) => {
        const item = answer.results?.[index]
        if (item && !('error' in item)) read.resolve(item.result)
        else {
          const status = item && 'status' in item ? item.status : 500
          const message = item && 'error' in item ? item.error : 'no result'
          read.reject(new PreviewHubError(`Preview hub: ${message}`, 'http', {status}))
        }
      })
    }

    function send() {
      const reads = batch ?? []
      batch = null
      if (reads.length === 1 || singleReads) {
        for (const read of reads) void readOne(read)
        return
      }
      for (let start = 0; start < reads.length; start += PREVIEW_HUB_MAX_BATCH) {
        const chunk = reads.slice(start, start + PREVIEW_HUB_MAX_BATCH)
        void (chunk.length === 1 ? readOne(chunk[0]) : readMany(chunk))
      }
    }

    return {
      query<T>(query: string, params: Record<string, unknown> = {}, label?: string) {
        return new Promise<T>((resolve, reject) => {
          if (!batch) {
            batch = []
            // Reads a loader starts together (`Promise.all`) reach here a few microtasks apart.
            setTimeout(send, 0)
          }
          batch.push({query, params, label, resolve: resolve as (result: unknown) => void, reject})
        })
      },
      debug(pathAndSearch) {
        return service.fetch(`${HUB_ORIGIN}${pathAndSearch}`, {headers: headers()})
      },
      async overlay(document, seq) {
        const {applied} = await callHub<{applied: boolean}>(
          service,
          '/overlay',
          headers(),
          {document, seq},
          timeoutMs,
        )
        return applied
      },
      events(search, signal) {
        return service.fetch(`${HUB_ORIGIN}/events${search}`, {headers: headers(), signal})
      },
      socket(search) {
        return service.fetch(`${HUB_ORIGIN}/socket${search}`, {
          headers: headers({upgrade: 'websocket'}),
        })
      },
      editSocket() {
        return service.fetch(`${HUB_ORIGIN}/socket`, {
          headers: headers({upgrade: 'websocket', [LIVE_EDIT_HEADER]: '1'}),
        })
      },
    }
  }

  function previewHub(client: PreviewHubClientLike): PreviewHub | null {
    const name = previewHubName(client.config().perspective)
    return name ? hubFor(name) : null
  }

  return {hubFor, previewHub}
}

/** Default cookie that authorises `/api/preview/live-edit`. */
export const LIVE_EDIT_COOKIE = 'sanity-live-edit'
export const LIVE_EDIT_PATH = '/api/preview/live-edit'
/** A Studio session token lasts this long; the plugin asks for a new one on a 401. */
export const LIVE_EDIT_TTL_S = 12 * 60 * 60

async function hmac(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    {name: 'HMAC', hash: 'SHA-256'},
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message))
  return btoa(String.fromCharCode(...new Uint8Array(signature)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

function sign(secret: string, expires: number): Promise<string> {
  return hmac(secret, `live-edit:${expires}`)
}

function sameString(a: string, b: string) {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/** A signed `<expires>.<signature>` token for the live-edit cookie. */
export async function createLiveEditToken(secret: string, now = Date.now()): Promise<string> {
  const expires = Math.floor(now / 1000) + LIVE_EDIT_TTL_S
  return `${expires}.${await sign(secret, expires)}`
}

/** Whether a live-edit cookie value is a valid, unexpired token. */
export async function verifyLiveEditToken(
  secret: string,
  token: string | undefined,
  now = Date.now(),
): Promise<boolean> {
  if (!token) return false
  const [raw, signature] = token.split('.')
  const expires = Number(raw)
  if (!Number.isInteger(expires) || expires < now / 1000 || !signature) return false
  return sameString(await sign(secret, expires), signature)
}

/** How long a live ticket opens sockets and polls. Pages hand out a fresh one on every render. */
export const LIVE_TICKET_TTL_S = 12 * 60 * 60

const HUB_NAME = /^[\w.,-]{1,256}$/

/**
 * The hub name for a preview perspective: `drafts`, or a release stack such as `rABC,drafts`.
 * `null` for perspectives that have no hub (`published`, `raw`).
 */
export function previewHubName(perspective: unknown): string | null {
  const name = Array.isArray(perspective)
    ? perspective.join(',')
    : typeof perspective === 'string' && perspective
      ? perspective
      : 'drafts'
  if (name === 'published' || name === 'raw' || !HUB_NAME.test(name)) return null
  return name
}

/**
 * A live ticket: proof, signed by the site, that a page was rendered in preview mode for one hub
 * (`<hub>.<expires>.<signature>`). The page hands it to its tab, which sends it with the socket
 * and the long poll. A Worker entry can check it without the framework's preview cookie, which
 * only the framework can read (Next.js's draft mode cookie is a per-build value).
 */
export async function createLiveTicket(
  secret: string,
  hub: string,
  now = Date.now(),
): Promise<string> {
  if (!HUB_NAME.test(hub)) throw new Error(`Invalid preview hub name: ${hub}`)
  // Rounded up to the hour, so every render within an hour hands out the same ticket and a page
  // refresh doesn't look like a new one to the tab.
  const expires = Math.ceil(now / 1000 / 3600) * 3600 + LIVE_TICKET_TTL_S
  return `${hub}.${expires}.${await hmac(secret, `live:${hub}:${expires}`)}`
}

/** The hub a live ticket opens, or `null` when it is missing, forged or expired. */
export async function verifyLiveTicket(
  secret: string,
  ticket: string | null | undefined,
  now = Date.now(),
): Promise<string | null> {
  if (!ticket) return null
  const last = ticket.lastIndexOf('.')
  const middle = ticket.lastIndexOf('.', last - 1)
  if (middle <= 0) return null
  const hub = ticket.slice(0, middle)
  const expires = Number(ticket.slice(middle + 1, last))
  const signature = ticket.slice(last + 1)
  if (!HUB_NAME.test(hub) || !Number.isInteger(expires) || expires < now / 1000 || !signature) {
    return null
  }
  return sameString(await hmac(secret, `live:${hub}:${expires}`), signature) ? hub : null
}
