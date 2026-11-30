/**
 * The Visual Editor's whole server surface as one `Request → Response` function, for frameworks
 * without a preview mode of their own (React Router, Hydrogen) and for any runtime with web
 * `Request`/`Response` (Oxygen, Workers, Vercel, Netlify, Node). Call `handle(request)` before the
 * framework's handler; it answers its own routes and returns `null` for everything else. Loaders
 * read the request's preview state with `preview(request)`.
 *
 * Preview mode is a signed, expiring preview-session cookie, set when the Studio's Presentation
 * tool opens `<previewModePath>/enable` with a valid preview secret. A short link leaves a
 * link-session cookie instead (signed under another label), which turns preview on but can't
 * mint links. Neither cookie carries the secret.
 */
import {validatePreviewUrl} from '@sanity/preview-url-secret'

import {
  parsePerspective,
  PERSPECTIVE_COOKIE,
  type PreviewPerspective,
  serializePerspective,
} from '../core/perspective'
import {STUDIO_PREVIEW_PARAM} from '../core/protocol'
import {
  createPreviewBar,
  type PreviewBarOptions,
  type PreviewClient,
  type PreviewContext,
} from './preview-bar'
import {renderPreviewLinkErrorHtml, type PreviewLinkErrorRenderer} from './link-error-html'
import {
  LINK_SESSION_COOKIE,
  PREVIEW_SESSION_COOKIE,
  signLinkSession,
  signPreviewSession,
  verifyLinkSession,
  verifyPreviewSession,
} from './link-session'
import {
  createLiveEditToken,
  createPreviewHubClient,
  LIVE_EDIT_COOKIE,
  LIVE_EDIT_PATH,
  LIVE_EDIT_TTL_S,
  type PreviewHub,
  type PreviewHubFetcher,
  verifyLiveEditToken,
  withHubLinks,
} from './preview-hub'

/** A preview session lasts this long; the Studio starts a new one each time it opens the site. */
export const PREVIEW_SESSION_TTL_S = 12 * 60 * 60

export type VisualEditorHandlerOptions = PreviewBarOptions & {
  /**
   * Signs the preview-session, link-session and live-edit cookies. Server-side only: generate a
   * long random value (`openssl rand -base64 32`).
   */
  secret: string
  /**
   * A server Sanity client with a read token: validates the Studio's preview secret and reads
   * drafts. Its perspective doesn't matter; the handler sets it per request.
   */
  client: PreviewClient & Parameters<typeof validatePreviewUrl>[0]
  /**
   * The realtime preview hub: a service binding on Cloudflare (`() => env.PREVIEW_HUB`), or
   * `() => remotePreviewHub({url, secret})` anywhere else. Omit it for no live updates.
   */
  hub?: () => PreviewHubFetcher | undefined
  /**
   * Where the Studio turns preview on and off: `<path>/enable` and `<path>/disable`. Point the
   * Studio plugin's `previewUrl.previewMode.enable` at the first. Default `/api/preview-mode`.
   */
  previewModePath?: string
  /** Preview session lifetime in seconds. Default 12 hours. */
  previewSessionTtlSeconds?: number
  /** Default `__sanity_preview`. */
  previewCookie?: string
  /** Default `__sanity_preview_link`. */
  linkSessionCookie?: string
  /** Hub and live-edit routes; the defaults match the browser and Studio plugin. */
  routes?: {
    /** Default `/api/preview/socket`. */
    socket?: string
    /** Default `/api/preview/events`. */
    events?: string
    /** Default `/api/preview/live-edit` (also `/session` and `/socket` under it). */
    liveEdit?: string
    /** Debug hub prefix (`/stats`, `/bench`). Default `/api/preview/hub`. */
    debug?: string
  }
  /** Largest unsaved Studio document accepted, in bytes. Default 1 MB. */
  maxLiveEditBytes?: number
  /** Custom expired/unavailable `/p/<code>` page. Default `renderPreviewLinkErrorHtml`. */
  renderLinkError?: PreviewLinkErrorRenderer
}

/** A request's preview state, for loaders. */
export type VisualEditorPreview = {
  /** Preview mode is on: an editor's session or a short link's. */
  enabled: boolean
  /** Preview came from a short link: the bar hides sharing. */
  linkSession: boolean
  /** The perspective the request applies. `published` outside preview. */
  perspective: PreviewPerspective
  /**
   * The request's Sanity client: the perspective applied, no stega and no CDN in preview; the
   * published perspective on the CDN otherwise.
   */
  client: PreviewClient
  /**
   * Reads through the realtime preview hub in preview when there is one (shared, cached and
   * updated live), else through `client`. `label` names the reader in the hub's events.
   */
  fetch<T = unknown>(query: string, params?: Record<string, unknown>, label?: string): Promise<T>
  /** The hub for this request's perspective, or `null` (outside preview, or no hub). */
  hub: PreviewHub | null
  /**
   * Props for the client component (`<VisualEditor {...preview.props} />`): serializable, safe
   * to return from a loader.
   */
  props: {enabled: boolean; basePath: string; direct: boolean}
}

const PRIVATE = {'cache-control': 'private, no-store', 'x-robots-tag': 'noindex'}

function trim(path: string) {
  return path.replace(/\/+$/, '')
}

/** Cookie values by name from a `Cookie` header. */
export function readCookies(request: Request): Map<string, string> {
  const jar = new Map<string, string>()
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const index = part.indexOf('=')
    if (index < 0) continue
    const name = part.slice(0, index).trim()
    if (!name || jar.has(name)) continue
    try {
      jar.set(name, decodeURIComponent(part.slice(index + 1).trim()))
    } catch {
      jar.set(name, part.slice(index + 1).trim())
    }
  }
  return jar
}

type CookieOptions = {
  path?: string
  maxAge?: number
  sameSite?: 'Strict' | 'Lax' | 'None'
}

/**
 * `SameSite=None; Secure` by default, so preview works inside the Studio's Presentation iframe;
 * `Lax` on plain-HTTP local development.
 */
function cookie(request: Request, name: string, value: string, options: CookieOptions = {}) {
  const secure = new URL(request.url).protocol === 'https:'
  const sameSite = options.sameSite ?? (secure ? 'None' : 'Lax')
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${options.path ?? '/'}`]
  if (options.maxAge !== undefined) parts.push(`Max-Age=${options.maxAge}`)
  parts.push('HttpOnly')
  if (secure) parts.push('Secure')
  parts.push(`SameSite=${sameSite === 'None' && !secure ? 'Lax' : sameSite}`)
  return parts.join('; ')
}

function text(body: string, status: number) {
  return new Response(body, {status, headers: PRIVATE})
}

/** A same-origin, root-relative path, or `/`. */
function safeRedirect(value: string | null | undefined) {
  return value && value.startsWith('/') && !value.startsWith('//') && !value.includes('\\')
    ? value
    : '/'
}

export function createVisualEditorHandler(options: VisualEditorHandlerOptions) {
  const {
    secret,
    client,
    hub,
    previewModePath = '/api/preview-mode',
    previewSessionTtlSeconds = PREVIEW_SESSION_TTL_S,
    previewCookie = PREVIEW_SESSION_COOKIE,
    linkSessionCookie = LINK_SESSION_COOKIE,
    routes = {},
    maxLiveEditBytes = 1_000_000,
    renderLinkError,
    ...barOptions
  } = options
  if (!secret) throw new Error('sanity-visual-editor: `secret` is empty')
  const bar = createPreviewBar({...barOptions, links: withHubLinks(barOptions.links, hub)})
  const {hubFor, previewHub} = createPreviewHubClient(hub ?? (() => undefined))
  const direct = Boolean(hub?.()?.connect)

  const modeBase = trim(previewModePath)
  const barBase = trim(bar.options.basePath)
  const linkBase = trim(bar.options.linkRoute)
  const socketPath = trim(routes.socket ?? '/api/preview/socket')
  const eventsPath = trim(routes.events ?? '/api/preview/events')
  const liveEditPath = trim(routes.liveEdit ?? LIVE_EDIT_PATH)
  const liveEditSocketPath = `${liveEditPath}/socket`
  const liveEditSessionPath = `${liveEditPath}/session`
  const debugPath = trim(routes.debug ?? '/api/preview/hub')

  const published = () => client.withConfig({perspective: 'published', useCdn: true})

  /** The request's preview state. Cheap: two cookie signatures at most, no network. */
  async function preview(request: Request): Promise<VisualEditorPreview> {
    const jar = readCookies(request)
    let enabled = (await verifyPreviewSession(secret, jar.get(previewCookie))) !== null
    let linkSession = false
    if (!enabled && (await verifyLinkSession(secret, jar.get(linkSessionCookie))) !== null) {
      enabled = linkSession = true
    }
    // The Studio's document thumbnails load the site with `?studio-preview`: show published.
    if (new URL(request.url).searchParams.has(STUDIO_PREVIEW_PARAM)) enabled = false
    const perspective: PreviewPerspective = enabled
      ? parsePerspective(jar.get(PERSPECTIVE_COOKIE))
      : 'published'
    const requestClient = enabled
      ? client.withConfig({perspective, stega: false, useCdn: false})
      : published()
    const requestHub = enabled ? previewHub({config: () => ({perspective})}) : null
    return {
      enabled,
      linkSession,
      perspective,
      client: requestClient,
      hub: requestHub,
      fetch: (query, params = {}, label) =>
        requestHub ? requestHub.query(query, params, label) : requestClient.fetch(query, params),
      props: {enabled, basePath: barBase, direct},
    }
  }

  function context(request: Request, state: VisualEditorPreview): PreviewContext {
    return {
      request,
      previewEnabled: state.enabled,
      client,
      perspective: state.perspective,
      linkSession: state.linkSession,
    }
  }

  async function enablePreview(request: Request): Promise<Response> {
    const result = await validatePreviewUrl(client, request.url)
    if (!result.isValid) return text('Invalid preview secret', 401)
    const expiresAt = Date.now() + previewSessionTtlSeconds * 1000
    const headers = new Headers(PRIVATE)
    headers.set('location', safeRedirect(result.redirectTo))
    headers.append(
      'set-cookie',
      cookie(request, previewCookie, await signPreviewSession(secret, expiresAt), {
        maxAge: previewSessionTtlSeconds,
      }),
    )
    // An editor's session replaces a link's.
    headers.append('set-cookie', cookie(request, linkSessionCookie, '', {maxAge: 0}))
    if (result.studioPreviewPerspective) {
      const perspective = parsePerspective(result.studioPreviewPerspective)
      headers.append(
        'set-cookie',
        cookie(request, PERSPECTIVE_COOKIE, serializePerspective(perspective)),
      )
    }
    return new Response(null, {status: 307, headers})
  }

  function clearPreview(request: Request, headers: Headers) {
    for (const name of [previewCookie, linkSessionCookie, PERSPECTIVE_COOKIE]) {
      headers.append('set-cookie', cookie(request, name, '', {maxAge: 0}))
    }
  }

  async function openLink(request: Request, code: string): Promise<Response> {
    const result = await bar.resolveLink(code)
    const maxAge =
      result.status === 200 ? Math.floor((result.link.expiresAt - Date.now()) / 1000) : 0
    if (result.status === 200 && maxAge > 0) {
      const headers = new Headers(PRIVATE)
      headers.set('location', result.link.pathname)
      headers.append(
        'set-cookie',
        cookie(request, linkSessionCookie, await signLinkSession(secret, result.link.expiresAt), {
          maxAge,
        }),
      )
      headers.append(
        'set-cookie',
        cookie(request, PERSPECTIVE_COOKIE, serializePerspective(result.link.perspective)),
      )
      return new Response(null, {status: 307, headers})
    }
    const status = result.status === 200 ? 404 : result.status
    const expired = status === 404
    const {brand, studioPath} = bar.options
    const rendered = renderLinkError
      ? await renderLinkError({status, expired, brand, studioPath, request})
      : renderPreviewLinkErrorHtml({expired, brand, studioPath})
    if (rendered instanceof Response) return rendered
    return new Response(rendered, {
      status,
      headers: {...PRIVATE, 'content-type': 'text/html; charset=utf-8'},
    })
  }

  async function hubRoutes(
    request: Request,
    url: URL,
    state: () => Promise<VisualEditorPreview>,
  ): Promise<Response | null> {
    const {pathname} = url
    const method = request.method
    const liveEditSession = async () =>
      verifyLiveEditToken(secret, readCookies(request).get(LIVE_EDIT_COOKIE))

    if (pathname === socketPath || pathname === liveEditSocketPath) {
      // A plain GET asks how to connect: a remote hub answers with URLs the browser opens on
      // the hub itself; a service binding answers 426, and the browser upgrades here.
      const upgrade = request.headers.get('upgrade')?.toLowerCase() === 'websocket'
      if (!upgrade && method !== 'GET') return text('Expected a WebSocket', 426)
      const edits = pathname === liveEditSocketPath
      let target: PreviewHub | null
      if (edits) {
        if (!(await liveEditSession())) return text('No live-edit session', 401)
        target = hubFor('drafts')
        if (!target) return text('No preview hub', 503)
      } else {
        const current = await state()
        if (!current.enabled) return text('Preview mode only', 403)
        target = current.hub
        if (!target) return new Response(null, {status: 204, headers: PRIVATE})
      }
      if (!upgrade) {
        const connect = await target.connect({liveEdit: edits})
        if (!connect) return text('Expected a WebSocket', 426)
        return Response.json(connect, {headers: PRIVATE})
      }
      return edits ? target.editSocket() : target.socket(url.search)
    }

    if (pathname === eventsPath && method === 'GET') {
      const current = await state()
      if (!current.enabled) return text('Preview mode only', 403)
      if (!current.hub) return new Response(null, {status: 204, headers: PRIVATE})
      const upstream = await current.hub.events(url.search, request.signal)
      return new Response(await upstream.text(), {
        status: upstream.status,
        headers: {...PRIVATE, 'content-type': 'application/json'},
      })
    }

    if (pathname === liveEditSessionPath && method === 'POST') {
      const {isValid} = await validatePreviewUrl(client, request.url)
      if (!isValid) return text('Invalid preview secret', 401)
      const headers = new Headers(PRIVATE)
      headers.append(
        'set-cookie',
        cookie(request, LIVE_EDIT_COOKIE, await createLiveEditToken(secret), {
          path: liveEditPath,
          maxAge: LIVE_EDIT_TTL_S,
          sameSite: 'Strict',
        }),
      )
      return new Response(null, {status: 204, headers})
    }

    if (pathname === liveEditPath && method === 'POST') {
      if (!(await liveEditSession())) return text('No live-edit session', 401)
      const body = await request.text()
      if (body.length > maxLiveEditBytes) return text('Document too large', 413)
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
      const target = hubFor('drafts')
      if (!target) return Response.json({applied: false}, {status: 503, headers: PRIVATE})
      const applied = await target.overlay(document as {_id: string; _type?: string}, seq)
      return Response.json({applied}, {status: 202, headers: PRIVATE})
    }

    if (pathname.startsWith(`${debugPath}/`) && method === 'GET') {
      const sub = pathname.slice(debugPath.length + 1)
      if (sub !== 'stats' && sub !== 'bench') return text('Not found', 404)
      const current = await state()
      if (!current.enabled) return text('Preview mode only', 403)
      if (!current.hub) {
        return Response.json(
          {hub: null, perspective: serializePerspective(current.perspective)},
          {headers: PRIVATE},
        )
      }
      const upstream = await current.hub.debug(`/${sub}${url.search}`)
      return new Response(await upstream.text(), {
        status: upstream.status,
        headers: {...PRIVATE, 'content-type': 'application/json'},
      })
    }
    return null
  }

  /**
   * Answers the Visual Editor's routes, or `null` for any other request (hand it to the
   * framework). Routes: `<previewModePath>/{enable,disable}`, `/p/<code>`,
   * `<basePath>/{perspective,exit,resolve,document,share}`, and with a hub the socket, events,
   * live-edit and debug routes.
   */
  async function handle(request: Request): Promise<Response | null> {
    const url = new URL(request.url)
    const {pathname} = url
    const method = request.method
    let cached: Promise<VisualEditorPreview> | undefined
    const state = () => (cached ??= preview(request))

    if (pathname === `${modeBase}/enable` && method === 'GET') return enablePreview(request)
    if (pathname === `${modeBase}/disable` && method === 'GET') {
      const headers = new Headers(PRIVATE)
      headers.set('location', safeRedirect(url.searchParams.get('redirect')))
      clearPreview(request, headers)
      return new Response(null, {status: 307, headers})
    }

    if (method === 'GET' && pathname.startsWith(`${linkBase}/`)) {
      const code = pathname.slice(linkBase.length + 1)
      if (code && !code.includes('/')) return openLink(request, code)
    }

    if (pathname.startsWith(`${barBase}/`)) {
      const action = pathname.slice(barBase.length + 1)
      if (method === 'POST' && action === 'exit') {
        return bar.exit({request}, (headers) => clearPreview(request, headers))
      }
      const ctx = () => state().then((current) => context(request, current))
      if (method === 'POST' && action === 'perspective') return bar.perspective(await ctx())
      if (method === 'POST' && action === 'share') return bar.share(await ctx())
      if (method === 'GET' && action === 'resolve') return bar.resolveHref(await ctx())
      if (method === 'GET' && action === 'document') return bar.pageDocument(await ctx())
    }

    return hub ? hubRoutes(request, url, state) : null
  }

  /** The bar page's data (`<basePath>`), or `null` outside preview: answer 404. */
  async function loadBar(request: Request) {
    return bar.loadBar(context(request, await preview(request)))
  }

  /**
   * Marks a framework response for a previewing request as private, so no CDN or full-page cache
   * (Oxygen's included) keeps draft content or serves it to the public.
   */
  function finalize(state: Pick<VisualEditorPreview, 'enabled'>, response: Response): Response {
    if (!state.enabled) return response
    const headers = new Headers(response.headers)
    for (const [key, value] of Object.entries(PRIVATE)) headers.set(key, value)
    headers.append('vary', 'cookie')
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    })
  }

  return {
    handle,
    preview,
    loadBar,
    finalize,
    hubFor,
    previewHub,
    bar,
    options: {...bar.options, previewModePath: modeBase, previewCookie, linkSessionCookie},
  }
}

export type VisualEditorHandler = ReturnType<typeof createVisualEditorHandler>
