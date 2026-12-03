/**
 * Client for the Cloudflare realtime preview hub Worker/DO, plus signed HMAC session tokens for
 * the Studio live-edit endpoints (`/api/preview/live-edit*`).
 *
 * The hub always runs on Cloudflare. A site on Cloudflare reaches it through a service binding;
 * a site anywhere else (Oxygen, Vercel, Netlify, Node) reaches it over HTTPS with
 * {@link remotePreviewHub}, and its browsers connect to the hub directly.
 */
import {
  createHubToken,
  HUB_AUTH_HEADER,
  HUB_LIVE_EDIT_HEADER as LIVE_EDIT_HEADER,
  HUB_PERSPECTIVE_HEADER as PERSPECTIVE_HEADER,
  type HubConnectInfo,
  sha256,
  signHubRequest,
} from '../core/hub-auth'

import {
  PREVIEW_LINK_KEY_PREFIX,
  type PreviewLinkStore,
  type PreviewLinkValue,
} from '../core/preview-links'

import type {PreviewBarOptions} from './preview-bar'

const HUB_ORIGIN = 'https://preview-hub.internal'

/** Minimal Cloudflare Worker `Fetcher` shape (no `@cloudflare/workers-types` required). */
export type PreviewHubFetcher = {
  fetch(input: string | Request, init?: RequestInit): Promise<Response>
  /**
   * Set by {@link remotePreviewHub}: URLs a browser opens to reach the hub directly. A service
   * binding has none; its browsers go through the site's own socket route. (Not `connect`: a
   * Cloudflare `Fetcher` already has a `connect()`, for TCP sockets.)
   */
  hubConnectInfo?(perspective: string, liveEdit: boolean): Promise<HubConnectInfo>
}

/** Whether the hub is reached over HTTPS ({@link remotePreviewHub}), not through a binding. */
export function isRemotePreviewHub(hub: PreviewHubFetcher | undefined | null): boolean {
  return typeof hub?.hubConnectInfo === 'function'
}

export type RemotePreviewHubOptions = {
  /** The hub worker's public origin, e.g. `https://preview-hub.example.workers.dev`. */
  url: string
  /** The hub worker's `PREVIEW_HUB_SECRET`. Keep it server-side. */
  secret: string
  /** Defaults to the global `fetch`. */
  fetch?: typeof fetch
}

/**
 * A hub reached over HTTPS rather than a service binding, for sites not on Cloudflare. Every
 * request is signed with the shared secret; WebSockets can't be proxied through most serverless
 * functions, so `socket()`/`editSocket()` answer `426` and browsers use `connect()` URLs instead.
 *
 * ```ts
 * const {previewHub} = createPreviewHubClient(() =>
 *   remotePreviewHub({url: env.PREVIEW_HUB_URL, secret: env.PREVIEW_HUB_SECRET}),
 * )
 * ```
 */
export function remotePreviewHub(options: RemotePreviewHubOptions): PreviewHubFetcher {
  const origin = new URL(options.url).origin
  const doFetch = options.fetch ?? fetch
  return {
    async fetch(input, init = {}) {
      const request = new Request(input, init)
      const url = new URL(request.url)
      const path = `${url.pathname}${url.search}`
      const headers = new Headers(request.headers)
      if (headers.get('upgrade')?.toLowerCase() === 'websocket') {
        return new Response('A remote preview hub takes WebSockets directly from the browser', {
          status: 426,
        })
      }
      const body = request.method === 'GET' || request.method === 'HEAD' ? '' : await request.text()
      headers.set(
        HUB_AUTH_HEADER,
        await signHubRequest(options.secret, {
          method: request.method,
          path,
          perspective: headers.get(PERSPECTIVE_HEADER) ?? 'drafts',
          liveEdit: headers.get(LIVE_EDIT_HEADER) === '1',
          bodyHash: await sha256(body),
        }),
      )
      return doFetch(`${origin}${path}`, {
        method: request.method,
        headers,
        body: body || undefined,
        signal: init.signal ?? undefined,
      })
    },
    async hubConnectInfo(perspective, liveEdit) {
      const {token, expiresAt} = await createHubToken(options.secret, {perspective, liveEdit})
      const q = `?token=${encodeURIComponent(token)}`
      const socket = new URL(`/socket${q}`, origin)
      socket.protocol = socket.protocol === 'http:' ? 'ws:' : 'wss:'
      return {
        socket: socket.href,
        events: liveEdit ? undefined : new URL(`/events${q}`, origin).href,
        expiresAt,
      }
    },
  }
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
  /**
   * For a remote hub ({@link remotePreviewHub}): URLs and a short-lived token the browser uses
   * to open its socket (and long poll) on the hub itself. `null` for a service binding: the
   * browser goes through the site's socket route. Pass `liveEdit` only after checking the
   * editor's live-edit session.
   */
  connect(options?: {liveEdit?: boolean}): Promise<HubConnectInfo | null>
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
      async connect(options) {
        return service.hubConnectInfo
          ? service.hubConnectInfo(name, options?.liveEdit === true)
          : null
      },
    }
  }

  function previewHub(client: PreviewHubClientLike): PreviewHub | null {
    const name = previewHubName(client.config().perspective)
    return name ? hubFor(name) : null
  }

  return {hubFor, previewHub}
}

/**
 * A short-link store kept by the hub worker (its `PREVIEW_LINKS` KV namespace), for sites with
 * no KV of their own. Takes the same getter as `createPreviewHubClient`: a service binding or
 * `remotePreviewHub()`.
 *
 * ```ts
 * links: {store: hubLinkStore(() => remotePreviewHub({url, secret}))}
 * ```
 */
export function hubLinkStore(getService: () => PreviewHubFetcher | undefined): PreviewLinkStore {
  function url(key: string) {
    if (!key.startsWith(PREVIEW_LINK_KEY_PREFIX)) throw new Error(`Invalid link key: ${key}`)
    const service = getService()
    if (!service) throw new Error('sanity-visual-editor: no preview hub for short links')
    return {service, href: `${HUB_ORIGIN}/links/${key.slice(PREVIEW_LINK_KEY_PREFIX.length)}`}
  }
  return {
    async get(key) {
      const {service, href} = url(key)
      const response = await service.fetch(href)
      if (response.status === 404) return null
      if (!response.ok) throw new Error(`Preview hub links: HTTP ${response.status}`)
      return response.json()
    },
    async put(key: string, value: PreviewLinkValue, ttlSeconds: number) {
      const {service, href} = url(key)
      const response = await service.fetch(href, {
        method: 'PUT',
        headers: {'content-type': 'application/json'},
        body: JSON.stringify({value, ttlSeconds}),
      })
      if (!response.ok) throw new Error(`Preview hub links: HTTP ${response.status}`)
    },
  }
}

/**
 * `links` with the hub filled in as the store where none is given: what the adapters do with
 * `links: true`.
 */
export function withHubLinks(
  links: PreviewBarOptions['links'],
  hub: (() => PreviewHubFetcher | undefined) | undefined,
): PreviewBarOptions['links'] {
  if (!links || !hub) return links
  if (links === true) return {store: hubLinkStore(hub)}
  return links.store ? links : {...links, store: hubLinkStore(hub)}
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
