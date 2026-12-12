/**
 * The whole Visual Editor server for frameworks with no preview mode of their own (TanStack Start,
 * a plain Worker, …): one `fetch` that answers every route ahead of the app, and `preview(request)`
 * for the app's data loaders. Web `Request` in, web `Response` out, so the framework only calls it.
 *
 * Preview mode is this plugin's own signed cookies, never a shared secret in the browser:
 * - the editor session, set by the route the Studio's `previewMode.enable` names once
 *   `validatePreviewUrl` has checked the Studio's preview secret. It turns preview on and proves an
 *   editor, so only it can mint short links;
 * - the link session a `/p/<code>` link leaves, expiring with the link. It turns preview on and
 *   nothing else.
 */
import {validatePreviewUrl} from '@sanity/preview-url-secret'

import type {PreviewBarBrand, PreviewBarData} from '../core/data'
import {parsePerspective, PERSPECTIVE_COOKIE, type PreviewPerspective} from '../core/perspective'
import {STUDIO_PREVIEW_PARAM} from '../core/protocol'
import {previewCookieOptions, readCookie, serializeCookie} from './cookies'
import {withHubFallback} from './hub-fallback'
import {
  createPreviewBar,
  deleteCookieHeader,
  type PreviewBarOptions,
  type PreviewClient,
  type PreviewContext,
  type PreviewModeSwitch,
  type VisualEditorAdapter,
} from './index'
import {renderPreviewLinkErrorHtml, type PreviewLinkErrorRenderer} from './link-error-html'
import {
  EDITOR_SESSION_COOKIE,
  EDITOR_SESSION_TTL_S,
  LINK_SESSION_COOKIE,
  signEditorSession,
  signLinkSession,
  verifyEditorSession,
  verifyLinkSession,
} from './link-session'
import {
  createPreviewHubClient,
  previewHubName,
  type PreviewHub,
  type PreviewHubFetcher,
} from './preview-hub'
import {createPreviewRoutes, noHubResponse, PREVIEW_ROUTES_PATH} from './preview-routes'

/** Default base path of the preview-mode routes (`<path>/enable`, `<path>/disable`). */
export const PREVIEW_MODE_PATH = '/api/preview-mode'

const PRIVATE_HEADERS = {'cache-control': 'private, no-store', 'x-robots-tag': 'noindex'}

export type VisualEditorHandlerOptions = PreviewBarOptions & {
  /**
   * A server Sanity client with a read token: it reads drafts in preview and checks the Studio's
   * preview secret when preview turns on.
   */
  client: PreviewClient & Parameters<typeof validatePreviewUrl>[0]
  /**
   * Signs the editor and link sessions (the preview cookies) and the Studio's live-edit cookie:
   * any long random string, kept on the server. Without it preview can't turn on.
   */
  secret: string | (() => string | undefined)
  /** The client for pages outside preview. Default `client` on `published`, from the CDN. */
  publishedClient?: () => PreviewClient
  /** The realtime preview hub's service binding (`() => env.PREVIEW_HUB`). Without it, no live preview. */
  hub?: () => PreviewHubFetcher | undefined
  /** The hub Worker's shared secret (its `PREVIEW_HUB_SECRET` var). Set both or neither. */
  hubSecret?: string | (() => string | undefined)
  /** The hub routes' base path. Default `/api/preview`. */
  routesPath?: string
  /**
   * Where preview turns on and off: `<path>/enable` is the Studio's `previewMode.enable`,
   * `<path>/disable` turns it off and goes home. Default `/api/preview-mode`.
   */
  previewModePath?: string
  /** Custom renderer for expired or unavailable `/p/<code>` screens (HTML string or `Response`). */
  renderLinkError?: PreviewLinkErrorRenderer
}

/**
 * The bar page's data as the server sends it: `PreviewBarData` without the brand's `icon`, which
 * is React (the Studio's own) and never set on the server. Plain JSON, so it passes through any
 * framework's loader serialization.
 */
export type SerializedPreviewBarData = Omit<PreviewBarData, 'brand'> & {
  brand: Omit<PreviewBarBrand, 'icon'>
}

/** What a page's loader needs: whether preview is on, and the client and hub to read with. */
export type VisualEditorPreview = {
  previewEnabled: boolean
  /** The perspective preview applies (`published` outside preview). */
  perspective: PreviewPerspective
  /** In preview: drafts in the bar's perspective, no CDN, no stega. Otherwise the published client. */
  client: PreviewClient
  /**
   * The request's preview hub (unsaved Studio edits included), or `null` outside preview, on
   * Published, or without a hub binding. Its `query` reads `client` when the hub can't answer.
   */
  hub: PreviewHub | null
}

export function createVisualEditorHandler(options: VisualEditorHandlerOptions) {
  const {
    client,
    secret,
    publishedClient,
    hub,
    hubSecret,
    routesPath,
    previewModePath,
    renderLinkError,
    ...barOptions
  } = options
  const bar = createPreviewBar(barOptions)
  const key = () => (typeof secret === 'function' ? secret() : secret) ?? ''
  const modePath = (previewModePath ?? PREVIEW_MODE_PATH).replace(/\/+$/, '')
  const hubClient = createPreviewHubClient(hub ?? (() => undefined), {secret: hubSecret})
  const linkPrefix = `${bar.options.linkRoute.replace(/\/+$/, '')}/`

  let warnedNoSecret = false
  // A request's loaders each read its preview state: its cookies are verified once.
  const verified = new WeakMap<Request, Promise<{editor: boolean; linkSession: boolean}>>()
  // One hub per request and perspective, so reads its loaders start together go as one request.
  const hubs = new WeakMap<Request, {perspective: string; hub: PreviewHub | null}>()

  /** The request's sessions. A valid editor session wins over a link session on the same browser. */
  function sessions(request: Request) {
    let found = verified.get(request)
    if (!found) {
      found = verifySessions(request)
      verified.set(request, found)
    }
    return found
  }

  async function verifySessions(request: Request) {
    const signing = key()
    if (!signing) {
      if (!warnedNoSecret) {
        warnedNoSecret = true
        console.warn('sanity-visual-editor: no `secret`, so preview can’t turn on')
      }
      return {editor: false, linkSession: false}
    }
    const editor =
      (await verifyEditorSession(signing, readCookie(request, EDITOR_SESSION_COOKIE))) !== null
    const linkSession =
      !editor &&
      (await verifyLinkSession(signing, readCookie(request, LINK_SESSION_COOKIE))) !== null
    return {editor, linkSession}
  }

  async function context(request: Request): Promise<PreviewContext> {
    const {editor, linkSession} = await sessions(request)
    return {
      request,
      // Studio thumbnails (`?studio-preview`) show the published page.
      previewEnabled:
        (editor || linkSession) && !new URL(request.url).searchParams.has(STUDIO_PREVIEW_PARAM),
      client,
      perspective: parsePerspective(readCookie(request, PERSPECTIVE_COOKIE)),
      linkSession,
      editor,
    }
  }

  const disablePreview: PreviewModeSwitch = (headers, request) => {
    headers.append('set-cookie', deleteCookieHeader(request, EDITOR_SESSION_COOKIE))
    headers.append('set-cookie', deleteCookieHeader(request, LINK_SESSION_COOKIE))
  }

  /** A short link turns preview on with a link session, expiring with the link. */
  const enablePreview: PreviewModeSwitch = async (headers, request, link) => {
    if (!link || !key()) return
    headers.append(
      'set-cookie',
      serializeCookie(LINK_SESSION_COOKIE, await signLinkSession(key(), link.expiresAt), {
        ...previewCookieOptions(request),
        maxAge: Math.floor((link.expiresAt - Date.now()) / 1000),
      }),
    )
  }

  const adapter: VisualEditorAdapter = {context, enablePreview, disablePreview}

  const routes = createPreviewRoutes({
    secret: key,
    hubFor: hubClient.hubFor,
    client,
    basePath: routesPath,
  })

  /**
   * `<previewModePath>/enable`: checks the Studio's preview secret (`validatePreviewUrl`), sets
   * the editor session and redirects to the page the Studio asked for.
   */
  async function enable(request: Request): Promise<Response> {
    if (!key())
      return new Response('Preview is off: no secret', {status: 503, headers: PRIVATE_HEADERS})
    const {isValid, redirectTo = '/'} = await validatePreviewUrl(client, request.url)
    if (!isValid) return new Response('Invalid secret', {status: 401, headers: PRIVATE_HEADERS})
    const headers = new Headers(PRIVATE_HEADERS)
    headers.set('location', redirectTo)
    headers.append(
      'set-cookie',
      serializeCookie(EDITOR_SESSION_COOKIE, await signEditorSession(key()), {
        ...previewCookieOptions(request),
        maxAge: EDITOR_SESSION_TTL_S,
      }),
    )
    headers.append('set-cookie', deleteCookieHeader(request, LINK_SESSION_COOKIE))
    return new Response(null, {status: 307, headers})
  }

  async function linkError(request: Request, status: 404 | 503): Promise<Response> {
    const expired = status === 404
    const {brand, studioPath} = bar.options
    const rendered = renderLinkError
      ? await renderLinkError({status, expired, brand, studioPath, request})
      : renderPreviewLinkErrorHtml({expired, brand, studioPath})
    if (rendered instanceof Response) return rendered
    return new Response(rendered, {
      status,
      headers: {'content-type': 'text/html; charset=utf-8', ...PRIVATE_HEADERS},
    })
  }

  /**
   * Answers every Visual Editor route, or returns `null` for the app: short links, the bar's
   * endpoints, preview mode on and off, and the hub's routes (WebSocket upgrades included, so
   * call it ahead of a framework that can't return a `101`).
   */
  async function handleRequest(request: Request): Promise<Response | null> {
    // Without a secret a link can't start a session: its page says it couldn't be opened.
    if (!key() && barOptions.links && new URL(request.url).pathname.startsWith(linkPrefix)) {
      return linkError(request, 503)
    }
    const opened = await bar.handleLink(request, adapter)
    if (opened) {
      return opened.status === 307 ? opened : linkError(request, opened.status === 503 ? 503 : 404)
    }

    const answered = await bar.handle(request, adapter)
    if (answered) return answered

    const {pathname} = new URL(request.url)
    const path = pathname.replace(/\/+$/, '')
    if (request.method === 'GET' && path === `${modePath}/enable`) return enable(request)
    if (request.method === 'GET' && path === `${modePath}/disable`) {
      const headers = new Headers(PRIVATE_HEADERS)
      headers.set('location', '/')
      headers.append('set-cookie', deleteCookieHeader(request, PERSPECTIVE_COOKIE))
      await disablePreview(headers, request)
      return new Response(null, {status: 307, headers})
    }

    const route = routes.route(pathname)
    if (!route) return null
    // A tab proves preview with its cookies (no ticket): its hub is the request's perspective.
    const ctx = await context(request)
    const hubName = ctx.previewEnabled ? previewHubName(ctx.perspective) : null
    if (ctx.previewEnabled && !hubName) {
      const noHub = noHubResponse(route, ctx.perspective)
      if (noHub) return noHub
    }
    return routes.handle(request, {fallbackHub: () => hubName})
  }

  return {
    /** For the app's server entry: `(await visualEditor.fetch(request)) ?? app.fetch(request)`. */
    fetch: handleRequest,
    /** The {@link VisualEditorAdapter}, for calling the framework-neutral server's handlers directly. */
    adapter,
    /** The framework-neutral server (`createPreviewBar`) behind `fetch`. */
    bar,
    /** The bar page's data, or `null` outside preview (render a 404). Pass it to `PreviewBarFrame`. */
    async loadBar(request: Request): Promise<SerializedPreviewBarData | null> {
      const data = await bar.loadBar(await context(request))
      if (!data) return null
      const {icon: _icon, ...brand} = data.brand
      return {...data, brand}
    },
    /**
     * Marks a page rendered in preview `private, no-store`, so no shared cache keeps (or serves)
     * draft content; a page outside preview passes through untouched. Pass the app's responses
     * through it: `visualEditor.finalize(request, await app.fetch(request))`.
     */
    async finalize(request: Request, response: Response): Promise<Response> {
      if (!(await context(request)).previewEnabled) return response
      const finalized = new Response(response.body, response)
      for (const [name, value] of Object.entries(PRIVATE_HEADERS))
        finalized.headers.set(name, value)
      return finalized
    },
    /** For the app's loaders: whether preview is on, and the client and hub to read with. */
    async preview(request: Request): Promise<VisualEditorPreview> {
      const ctx = await context(request)
      if (!ctx.previewEnabled) {
        return {
          previewEnabled: false,
          perspective: 'published',
          client: publishedClient
            ? publishedClient()
            : client.withConfig({perspective: 'published', useCdn: true}),
          hub: null,
        }
      }
      const perspective = ctx.perspective
      const reader = client.withConfig({perspective, useCdn: false, stega: false})
      const key = JSON.stringify(perspective)
      let cached = hubs.get(request)
      if (cached?.perspective !== key) {
        const name = previewHubName(perspective)
        const found = name ? hubClient.hubFor(name) : null
        const hub = found
          ? withHubFallback(found, (query, params) => reader.fetch(query, params))
          : null
        cached = {perspective: key, hub}
        hubs.set(request, cached)
      }
      return {previewEnabled: true, perspective, client: reader, hub: cached.hub}
    },
  }
}

export type VisualEditorHandler = ReturnType<typeof createVisualEditorHandler>
