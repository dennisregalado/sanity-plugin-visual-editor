/**
 * The realtime preview hub's site routes (`/api/preview/*`), framework-neutral: a web `Request`
 * in, a web `Response` out, or `null` for a path that isn't one of them.
 *
 * - `GET  socket`            tab → hub invalidations over a WebSocket (`101`); a plain GET gets
 *                            direct hub URLs when the hub is remote (`remotePreviewHub`)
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
  /**
   * The hub: a service binding (`() => env.PREVIEW_HUB`), or `remotePreviewHub()` off Cloudflare.
   * `undefined` turns the routes off.
   */
  hub: () => PreviewHubFetcher | undefined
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
  /** Largest unsaved document accepted, in bytes. Default `1_000_000`. */
  maxBytes?: number
}

const NO_STORE = {'cache-control': 'private, no-store', 'x-robots-tag': 'noindex'}

function text(body: string, status: number) {
  return new Response(body, {status, headers: NO_STORE})
}

function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const index = part.indexOf('=')
    if (index < 0 || part.slice(0, index).trim() !== name) continue
    try {
      return decodeURIComponent(part.slice(index + 1).trim())
    } catch {
      return undefined
    }
  }
  return undefined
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
  const {hubFor} = createPreviewHubClient(options.hub)
  const liveEditPath = `${basePath}${LIVE_EDIT_PATH.slice(PREVIEW_ROUTES_PATH.length)}`

  // Without a secret nothing verifies: tabs and the Studio are refused, never an error.
  async function tabHub(request: Request, url: URL): Promise<string | null> {
    const ticket = url.searchParams.get(LIVE_TICKET_PARAM)
    if (ticket) return secret() ? verifyLiveTicket(secret(), ticket) : null
    return (await options.fallbackHub?.(request)) ?? null
  }

  async function editor(request: Request) {
    if (!secret()) return false
    return verifyLiveEditToken(secret(), readCookie(request, LIVE_EDIT_COOKIE))
  }

  /** Answers a hub route, or returns `null` for any other path. */
  async function handle(request: Request): Promise<Response | null> {
    const url = new URL(request.url)
    if (!url.pathname.startsWith(`${basePath}/`)) return null
    const route = url.pathname.slice(basePath.length + 1).replace(/\/+$/, '')
    const method = request.method

    if (route === 'socket' || route === 'live-edit/socket') {
      if (method !== 'GET') return null
      // A plain GET asks how to connect: a remote hub (`remotePreviewHub`) answers with URLs the
      // browser opens on the hub itself; a service binding answers 426, and the browser upgrades.
      const upgrade = isUpgrade(request)
      const edits = route === 'live-edit/socket'
      let hub: PreviewHub | null
      if (edits) {
        if (!(await editor(request))) return text('No live-edit session', 401)
        hub = hubFor('drafts')
        if (!hub) return text('No preview hub', 503)
      } else {
        const name = await tabHub(request, url)
        if (!name) return text('Preview mode only', 403)
        hub = hubFor(name)
        // 204: nothing to follow (no hub binding). The tab stops trying.
        if (!hub) return new Response(null, {status: 204, headers: NO_STORE})
      }
      if (!upgrade) {
        const connect = await hub.connect({liveEdit: edits})
        return connect
          ? Response.json(connect, {headers: NO_STORE})
          : text('Expected a WebSocket', 426)
      }
      return edits ? hub.editSocket() : hub.socket(cursorSearch(url))
    }

    if (route === 'events' && method === 'GET') {
      const name = await tabHub(request, url)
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
      const name = await tabHub(request, url)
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
      const cookie = [
        `${LIVE_EDIT_COOKIE}=${encodeURIComponent(token)}`,
        `Path=${liveEditPath}`,
        `Max-Age=${LIVE_EDIT_TTL_S}`,
        'HttpOnly',
        ...(url.protocol === 'https:' ? ['Secure'] : []),
        'SameSite=Strict',
      ].join('; ')
      return new Response(null, {status: 204, headers: {...NO_STORE, 'set-cookie': cookie}})
    }

    if (route === 'live-edit' && method === 'POST') {
      if (!(await editor(request))) return text('No live-edit session', 401)
      const body = await request.text()
      if (body.length > maxBytes) return text('Document too large', 413)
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
    handle,
    /**
     * For a Worker entry, ahead of the framework: answers the two WebSocket routes and returns
     * `null` for everything else, which then goes to the framework.
     */
    async upgrade(request: Request): Promise<Response | null> {
      if (!isUpgrade(request)) return null
      const {pathname} = new URL(request.url)
      if (pathname !== `${basePath}/socket` && pathname !== `${liveEditPath}/socket`) return null
      return handle(request)
    },
  }
}

export type PreviewRoutes = ReturnType<typeof createPreviewRoutes>
