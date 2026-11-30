/**
 * Client for the Cloudflare realtime preview hub Worker/DO, plus signed HMAC session tokens for
 * the Studio live-edit endpoints (`/api/preview/live-edit*`).
 */

const HUB_ORIGIN = 'https://preview-hub.internal'
/** Must match `PERSPECTIVE_HEADER` in the preview hub worker. */
const PERSPECTIVE_HEADER = 'x-preview-perspective'
/** Must match `LIVE_EDIT_HEADER` in the preview hub worker. */
const LIVE_EDIT_HEADER = 'x-live-edit'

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
  /** `label` names the remote query reading it; the hub echoes it in events. */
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
 * Wraps a Cloudflare service binding (`env.PREVIEW_HUB`) into typed `previewHub(client)` and
 * `hubFor(name)` helpers.
 */
export function createPreviewHubClient(getService: () => PreviewHubFetcher | undefined) {
  function hubFor(name: string): PreviewHub | null {
    const service = getService()
    if (!service) return null
    // `raw` and `published` are not preview perspectives; never give them a hub.
    if (name === 'raw' || name === 'published') return null

    return {
      async query<T>(query: string, params: Record<string, unknown> = {}, label?: string) {
        const response = await service.fetch(`${HUB_ORIGIN}/query`, {
          method: 'POST',
          headers: {'content-type': 'application/json', [PERSPECTIVE_HEADER]: name},
          body: JSON.stringify({query, params, label}),
        })
        if (!response.ok) {
          throw new Error(`Preview hub: HTTP ${response.status} ${await response.text()}`)
        }
        const {result} = (await response.json()) as {result: T}
        return result
      },
      debug(pathAndSearch) {
        return service.fetch(`${HUB_ORIGIN}${pathAndSearch}`, {
          headers: {[PERSPECTIVE_HEADER]: name},
        })
      },
      async overlay(document, seq) {
        const response = await service.fetch(`${HUB_ORIGIN}/overlay`, {
          method: 'POST',
          headers: {'content-type': 'application/json', [PERSPECTIVE_HEADER]: name},
          body: JSON.stringify({document, seq}),
        })
        if (!response.ok) throw new Error(`Preview hub: HTTP ${response.status}`)
        return ((await response.json()) as {applied: boolean}).applied
      },
      events(search, signal) {
        return service.fetch(`${HUB_ORIGIN}/events${search}`, {
          headers: {[PERSPECTIVE_HEADER]: name},
          signal,
        })
      },
      socket(search) {
        return service.fetch(`${HUB_ORIGIN}/socket${search}`, {
          headers: {upgrade: 'websocket', [PERSPECTIVE_HEADER]: name},
        })
      },
      editSocket() {
        return service.fetch(`${HUB_ORIGIN}/socket`, {
          headers: {upgrade: 'websocket', [PERSPECTIVE_HEADER]: name, [LIVE_EDIT_HEADER]: '1'},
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
