/**
 * The realtime preview hub's site routes (`/api/preview/*`), framework-neutral: a web `Request`
 * in, a web `Response` out, or `null` for a path that isn't one of them.
 *
 * - `GET  socket`            tab → hub invalidations over a WebSocket (`101`)
 * - `GET  events`            the same as a long poll, where a socket can't open
 * - `GET  hub/stats|bench`   debug output of the tab's hub
 * - `POST live-edit/session` trades a Studio preview secret for the live-edit cookie
 * - `POST live-edit`         one unsaved Studio edit
 * - `GET  live-edit/socket`  unsaved Studio edits over a WebSocket (`101`)
 *
 * Tabs prove they are in preview with a live ticket (`createLiveTicket`), which names their hub;
 * the Studio proves an editor with the live-edit cookie. Neither needs the framework, so the
 * WebSocket routes also run in a Worker entry ahead of the framework, which can't return a `101`.
 */
import {validatePreviewUrl} from '@sanity/preview-url-secret'

import {byteLength, readCookie, serializeCookie} from './cookies'
import {
  createLiveEditToken,
  createPreviewHubClient,
  LIVE_EDIT_COOKIE,
  LIVE_EDIT_PATH,
  LIVE_EDIT_TTL_S,
  type PreviewHub,
  type PreviewHubFetcher,
  verifyLiveEditToken,
  verifyLiveTicket,
} from './preview-hub'

/** Default base path of the hub's site routes. */
export const PREVIEW_ROUTES_PATH = '/api/preview'
/** Query parameter carrying a tab's live ticket. */
export const LIVE_TICKET_PARAM = 'ticket'

export type PreviewRoutesOptions = {
  /**
   * Signs live tickets and the live-edit cookie. Keep it secret; any long random string. Empty
   * turns the routes off (refused, not errors).
   */
  secret: string | (() => string)
  /** The hub Worker's service binding (`() => env.PREVIEW_HUB`); `undefined` turns the routes off. */
  hub?: () => PreviewHubFetcher | undefined
  /**
   * The hub Worker's shared secret (its `PREVIEW_HUB_SECRET` var), sent with every call to it.
   * Not used with `hubFor`, whose client carries its own.
   */
  hubSecret?: string | (() => string | undefined)
  /** In place of `hub`: the hub for a name, from a `createPreviewHubClient` the caller already has. */
  hubFor?: (name: string) => PreviewHub | null
  /**
   * A server Sanity client with a read token, to check the Studio's preview secret when a
   * live-edit session starts. Without it, `live-edit/session` answers `404` (fine in a Worker
   * entry, which only serves the WebSocket routes).
   */
  client?: Parameters<typeof validatePreviewUrl>[0]
  /**
   * The hub for a request without a ticket (e.g. Next.js draft mode plus the perspective cookie),
   * so `hub/stats` opens from the address bar. Return `null` outside preview.
   */
  fallbackHub?: (request: Request) => Promise<string | null> | string | null
  /** Default `/api/preview`. */
  basePath?: string
  /**
   * Single routes moved off `basePath`, as full paths: the tab's `socket` and `events`, the debug
   * prefix `hub` (`<hub>/stats`, `<hub>/bench`) and the `liveEdit` prefix (`<liveEdit>`,
   * `<liveEdit>/session`, `<liveEdit>/socket`). The Studio plugin and the tab must be pointed at
   * the same paths.
   */
  paths?: {socket?: string; events?: string; hub?: string; liveEdit?: string}
  /** The live-edit session cookie. Default `sanity-live-edit`. */
  cookieName?: string
  /** Largest unsaved document accepted, in bytes. Default `1_000_000`. */
  maxBytes?: number
}

const NO_STORE = {'cache-control': 'private, no-store', 'x-robots-tag': 'noindex'}

function text(body: string, status: number) {
  return new Response(body, {status, headers: NO_STORE})
}

function isUpgrade(request: Request) {
  return request.headers.get('upgrade')?.toLowerCase() === 'websocket'
}

/** `?after=<cursor>` alone: the ticket stays on this side of the hub. */
function cursorSearch(url: URL) {
  const after = url.searchParams.get('after')
  return after ? `?${new URLSearchParams({after})}` : ''
}

export function createPreviewRoutes(options: PreviewRoutesOptions) {
  const basePath = (options.basePath ?? PREVIEW_ROUTES_PATH).replace(/\/+$/, '')
  const maxBytes = options.maxBytes ?? 1_000_000
  const secret = () => (typeof options.secret === 'function' ? options.secret() : options.secret)
  const hubFor =
    options.hubFor ??
    createPreviewHubClient(options.hub ?? (() => undefined), {secret: options.hubSecret}).hubFor
  const trim = (path: string) => path.replace(/\/+$/, '')
  const liveEditPath = trim(
    options.paths?.liveEdit ?? `${basePath}${LIVE_EDIT_PATH.slice(PREVIEW_ROUTES_PATH.length)}`,
  )
  const socketPath = trim(options.paths?.socket ?? `${basePath}/socket`)
  const eventsPath = trim(options.paths?.events ?? `${basePath}/events`)
  const hubPath = trim(options.paths?.hub ?? `${basePath}/hub`)
  const cookieName = options.cookieName ?? LIVE_EDIT_COOKIE

  /** The route a path names (`socket`, `live-edit/session`, …), or `null`. */
  function routeOf(pathname: string): string | null {
    const path = trim(pathname)
    if (path === socketPath) return 'socket'
    if (path === eventsPath) return 'events'
    if (path === `${hubPath}/stats`) return 'hub/stats'
    if (path === `${hubPath}/bench`) return 'hub/bench'
    if (path === liveEditPath) return 'live-edit'
    if (path === `${liveEditPath}/session`) return 'live-edit/session'
    if (path === `${liveEditPath}/socket`) return 'live-edit/socket'
    return null
  }

  // Without a secret nothing verifies: tabs and the Studio are refused, never an error.
  async function tabHub(
    request: Request,
    url: URL,
    fallbackHub: PreviewRoutesOptions['fallbackHub'],
  ): Promise<string | null> {
    const ticket = url.searchParams.get(LIVE_TICKET_PARAM)
    if (ticket) return secret() ? verifyLiveTicket(secret(), ticket) : null
    return (await fallbackHub?.(request)) ?? null
  }

  async function editor(request: Request) {
    if (!secret()) return false
    return verifyLiveEditToken(secret(), readCookie(request, cookieName))
  }

  /**
   * Answers a hub route, or returns `null` for any other path. `overrides.fallbackHub` replaces
   * the option of the same name for this request, for adapters whose preview state lives on the
   * request (SvelteKit's `event.locals`).
   */
  async function handle(
    request: Request,
    overrides: Pick<PreviewRoutesOptions, 'fallbackHub'> = {},
  ): Promise<Response | null> {
    const url = new URL(request.url)
    const route = routeOf(url.pathname)
    if (!route) return null
    const method = request.method
    const fallbackHub = overrides.fallbackHub ?? options.fallbackHub

    if (route === 'socket' || route === 'live-edit/socket') {
      if (method !== 'GET') return null
      if (!isUpgrade(request)) return text('Expected a WebSocket', 426)
      if (route === 'live-edit/socket') {
        if (!(await editor(request))) return text('No live-edit session', 401)
        const hub = hubFor('drafts')
        return hub ? hub.editSocket() : text('No preview hub', 503)
      }
      const name = await tabHub(request, url, fallbackHub)
      if (!name) return text('Preview mode only', 403)
      const hub = hubFor(name)
      // Nothing to follow (no hub binding): the socket fails, the tab falls back to the long poll,
      // whose `204` stops it.
      return hub ? hub.socket(cursorSearch(url)) : noHubSocket()
    }

    if (route === 'events' && method === 'GET') {
      const name = await tabHub(request, url, fallbackHub)
      if (!name) return text('Preview mode only', 403)
      const hub = hubFor(name)
      if (!hub) return new Response(null, {status: 204, headers: NO_STORE})
      const upstream = await hub.events(cursorSearch(url), request.signal)
      return new Response(await upstream.text(), {
        status: upstream.status,
        headers: {'content-type': 'application/json', ...NO_STORE},
      })
    }

    if ((route === 'hub/stats' || route === 'hub/bench') && method === 'GET') {
      const name = await tabHub(request, url, fallbackHub)
      if (!name) return text('Preview mode only', 403)
      const hub = hubFor(name)
      if (!hub) {
        return Response.json(
          {hub: null, perspective: name, reason: 'No preview hub binding.'},
          {headers: NO_STORE},
        )
      }
      const search = new URLSearchParams(url.search)
      search.delete(LIVE_TICKET_PARAM)
      const query = search.size ? `?${search}` : ''
      const upstream = await hub.debug(`/${route.slice('hub/'.length)}${query}`)
      return new Response(await upstream.text(), {
        status: upstream.status,
        headers: {'content-type': 'application/json', ...NO_STORE},
      })
    }

    if (route === 'live-edit/session' && method === 'POST') {
      if (!options.client) return null
      if (!secret()) return text('Live edits are off: no secret', 503)
      const {isValid} = await validatePreviewUrl(options.client, request.url)
      if (!isValid) return text('Invalid preview secret', 401)
      const token = await createLiveEditToken(secret())
      const cookie = serializeCookie(cookieName, token, {
        path: liveEditPath,
        maxAge: LIVE_EDIT_TTL_S,
        httpOnly: true,
        secure: url.protocol === 'https:',
        sameSite: 'strict',
      })
      return new Response(null, {status: 204, headers: {...NO_STORE, 'set-cookie': cookie}})
    }

    if (route === 'live-edit' && method === 'POST') {
      if (!(await editor(request))) return text('No live-edit session', 401)
      // The declared length first, so an oversized body is refused before it is read.
      if (Number(request.headers.get('content-length')) > maxBytes) {
        return text('Document too large', 413)
      }
      const body = await request.text()
      if (byteLength(body) > maxBytes) return text('Document too large', 413)
      let parsed: {document?: {_id?: unknown; _type?: unknown}; seq?: unknown}
      try {
        parsed = JSON.parse(body) as typeof parsed
      } catch {
        return text('Invalid JSON', 400)
      }
      const {document, seq} = parsed
      if (
        !document ||
        typeof document._id !== 'string' ||
        !document._id.startsWith('drafts.') ||
        typeof seq !== 'number'
      ) {
        return text('Expected { document: draft, seq }', 400)
      }
      const hub = hubFor('drafts')
      if (!hub) return Response.json({applied: false}, {status: 503, headers: NO_STORE})
      const applied = await hub.overlay(document as {_id: string; _type?: string}, seq)
      return Response.json({applied}, {status: 202, headers: NO_STORE})
    }

    return null
  }

  return {
    basePath,
    /** The route a path names (`socket`, `events`, `hub/stats`, `live-edit`, …), or `null`. */
    route: routeOf,
    handle,
    /**
     * For a Worker entry, ahead of the framework: answers the two WebSocket routes and returns
     * `null` for everything else, which then goes to the framework.
     */
    async upgrade(request: Request): Promise<Response | null> {
      if (!isUpgrade(request)) return null
      const {pathname} = new URL(request.url)
      const route = routeOf(pathname)
      if (route !== 'socket' && route !== 'live-edit/socket') return null
      return handle(request)
    },
  }
}

export type PreviewRoutes = ReturnType<typeof createPreviewRoutes>

/**
 * Refuses a tab's WebSocket when there is no hub to follow. A browser can't see why an upgrade
 * failed, so the status means nothing to the tab (it falls back to the long poll, whose `204`
 * stops it). It is not `204`: Cloudflare's Vite plugin (miniflare) gives a refused upgrade's body
 * to a `Response`, which throws for a `204`, and the uncaught error took `vite dev` down.
 */
function noHubSocket() {
  return text('No preview hub to follow', 404)
}

/**
 * The answer to a tab's hub route while preview shows a perspective with no hub (Published, or
 * raw): reads go straight to Sanity. `204` for the long poll, so the tab stops trying, and a
 * refused upgrade for the socket;
 * an explanation for the debug routes; `null` for any other route. For adapters that prove
 * preview with a cookie rather than a ticket.
 */
export function noHubResponse(route: string | null, perspective: unknown): Response | null {
  if (route === 'socket') return noHubSocket()
  if (route === 'events') return new Response(null, {status: 204, headers: NO_STORE})
  if (route === 'hub/stats' || route === 'hub/bench') {
    return Response.json(
      {
        hub: null,
        perspective: String(perspective ?? ''),
        reason:
          'This perspective has no hub: reads go straight to Sanity. Switch the preview bar to Drafts or a release.',
      },
      {headers: NO_STORE},
    )
  }
  return null
}
