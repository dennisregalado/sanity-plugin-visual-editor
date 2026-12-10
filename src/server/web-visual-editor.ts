/**
 * The whole Visual Editor server for a framework with no preview mode of its own (React Router,
 * TanStack Start, a plain Worker): web `Request` in, web `Response` out. Preview is a signed
 * cookie, so the framework only has to call `handle` ahead of its own handler and read `preview`
 * in its loaders.
 *
 * - The Studio turns preview on at `enablePath` (`/preview/enable`, the Visual Editor tool's
 *   default `previewMode.enable`): the Studio's preview secret is checked as `next-sanity` and
 *   `@sanity/sveltekit` check it, and the browser gets a signed editor-session cookie.
 * - A short link turns preview on with a signed link-session cookie that expires with the link.
 *   Such a session can't mint links of its own.
 * - Neither cookie carries a secret; both are HMAC-signed with `secret`.
 *
 * The routes themselves are `createPreviewBar`'s and `createPreviewRoutes`'s, as on every adapter.
 */
import {validatePreviewUrl} from '@sanity/preview-url-secret'

import type {PreviewBarData} from '../core/data'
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
import {createPreviewRoutes, PREVIEW_ROUTES_PATH} from './preview-routes'

/** The Visual Editor tool's default `previewUrl.previewMode.enable`. */
export const PREVIEW_ENABLE_PATH = '/preview/enable'

const PRIVATE_HEADERS = {'cache-control': 'private, no-store', 'x-robots-tag': 'noindex'}

export type WebVisualEditorOptions = PreviewBarOptions & {
  /**
   * A server Sanity client with a read token: the bar's queries, the Studio's preview secret
   * check and the hub fallback read with it.
   */
  client: PreviewClient & Parameters<typeof validatePreviewUrl>[0]
  /**
   * Signs editor sessions, link sessions, live tickets and live edits: any long random string,
   * kept out of the client bundle. Without it preview can't be turned on.
   */
  secret: string | (() => string | undefined)
  /** The realtime preview hub's service binding (`() => env.PREVIEW_HUB`). Optional. */
  hub?: () => PreviewHubFetcher | undefined
  /** The hub Worker's shared secret (its `PREVIEW_HUB_SECRET` var). Set both or neither. */
  hubSecret?: string | (() => string | undefined)
  /** The hub routes' base path. Default `/api/preview`. */
  routesPath?: string
  /**
   * The route the Studio turns preview on at: the Visual Editor tool's `previewMode.enable`.
   * Default `/preview/enable`, the tool's own default.
   */
  enablePath?: string
  /** Custom page for an expired or unavailable `/p/<code>` (HTML string or `Response`). */
  renderLinkError?: PreviewLinkErrorRenderer
}

/** A request's preview state, from its signed cookies. */
export type WebPreviewState = {
  /** Preview is on: a live editor session or link session, and not a `?studio-preview` thumbnail. */
  enabled: boolean
  /** The perspective the bar selected (the perspective cookie). */
  perspective: PreviewPerspective
  /** The session was turned on through the Studio's preview secret. */
  editor: boolean
  /** The session was opened from a short link (and isn't an editor's). It can't mint links. */
  linkSession: boolean
}

function resolve(value: string | (() => string | undefined) | undefined) {
  return (typeof value === 'function' ? value() : value) ?? ''
}

export function createWebVisualEditor(options: WebVisualEditorOptions) {
  const {
    client,
    secret: secretOption,
    hub: hubBinding,
    hubSecret,
    routesPath,
    enablePath: enablePathOption,
    renderLinkError,
    ...barOptions
  } = options
  const bar = createPreviewBar(barOptions)
  const secret = () => resolve(secretOption)
  const enablePath = (enablePathOption ?? PREVIEW_ENABLE_PATH).replace(/\/+$/, '')
  const {hubFor} = createPreviewHubClient(hubBinding ?? (() => undefined), {secret: hubSecret})
  const routes = createPreviewRoutes({
    secret,
    hubFor,
    client,
    basePath: routesPath ?? PREVIEW_ROUTES_PATH,
  })

  let warnedNoSecret = false
  // `preview` runs for every loader of a request; the cookies are verified once per request.
  const states = new WeakMap<Request, Promise<WebPreviewState>>()

  async function readState(request: Request): Promise<WebPreviewState> {
    const perspective = parsePerspective(readCookie(request, PERSPECTIVE_COOKIE))
    const key = secret()
    if (!key) {
      if (!warnedNoSecret) {
        warnedNoSecret = true
        console.warn('sanity-visual-editor: no `secret`, so preview can’t be turned on')
      }
      return {enabled: false, perspective, editor: false, linkSession: false}
    }
    const editor =
      (await verifyEditorSession(key, readCookie(request, EDITOR_SESSION_COOKIE))) !== null
    // An editor who opens a short link keeps their own session, unmarked.
    const linkSession =
      !editor && (await verifyLinkSession(key, readCookie(request, LINK_SESSION_COOKIE))) !== null
    // Studio thumbnails (`?studio-preview`) render as the public sees the page.
    const thumbnail = new URL(request.url).searchParams.has(STUDIO_PREVIEW_PARAM)
    return {enabled: (editor || linkSession) && !thumbnail, perspective, editor, linkSession}
  }

  /** The request's preview state, from its signed cookies. */
  function preview(request: Request): Promise<WebPreviewState> {
    let state = states.get(request)
    if (!state) {
      state = readState(request)
      states.set(request, state)
    }
    return state
  }

  async function context(request: Request): Promise<PreviewContext> {
    const state = await preview(request)
    return {
      request,
      previewEnabled: state.enabled,
      client,
      perspective: state.perspective,
      linkSession: state.linkSession,
      editor: state.editor,
    }
  }

  /** A short link turns preview on with a signed link-session cookie, until the link expires. */
  const enablePreview: PreviewModeSwitch = async (headers, request, link) => {
    if (!link) return
    const maxAge = Math.floor((link.expiresAt - Date.now()) / 1000)
    headers.append(
      'set-cookie',
      serializeCookie(LINK_SESSION_COOKIE, await signLinkSession(secret(), link.expiresAt), {
        ...previewCookieOptions(request),
        maxAge,
      }),
    )
  }

  const disablePreview: PreviewModeSwitch = (headers, request) => {
    headers.append('set-cookie', deleteCookieHeader(request, EDITOR_SESSION_COOKIE))
    headers.append('set-cookie', deleteCookieHeader(request, LINK_SESSION_COOKIE))
  }

  const adapter: VisualEditorAdapter = {context, enablePreview, disablePreview}

  /**
   * `GET <enablePath>?sanity-preview-secret=…`: checks the Studio's preview secret, starts an
   * editor session and redirects to the page the Studio asked for.
   */
  async function enable(request: Request): Promise<Response> {
    if (!secret()) {
      return new Response('Preview is off: no secret', {status: 503, headers: PRIVATE_HEADERS})
    }
    const {isValid, redirectTo = '/'} = await validatePreviewUrl(client, request.url)
    if (!isValid) return new Response('Invalid secret', {status: 401, headers: PRIVATE_HEADERS})
    const headers = new Headers(PRIVATE_HEADERS)
    headers.set('location', redirectTo)
    headers.append(
      'set-cookie',
      serializeCookie(EDITOR_SESSION_COOKIE, await signEditorSession(secret()), {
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
   * Answers every Visual Editor route, or returns `null` for any other request, which then goes
   * to the framework: the Studio's `enablePath`, short links (`/p/<code>`), the bar's endpoints
   * (`/__visual-editor/*`) and the hub's routes (`/api/preview/*`, WebSocket `101`s included, so
   * call it from the server entry, ahead of the framework).
   */
  async function handle(request: Request): Promise<Response | null> {
    const {pathname} = new URL(request.url)
    if (request.method === 'GET' && pathname.replace(/\/+$/, '') === enablePath) {
      return enable(request)
    }

    // Without a secret a link can't start a session: its page says it couldn't be opened.
    const linkBase = bar.options.linkRoute.replace(/\/+$/, '')
    if (!secret() && barOptions.links && pathname.startsWith(`${linkBase}/`)) {
      return linkError(request, 503)
    }
    const opened = await bar.handleLink(request, adapter)
    if (opened) {
      return opened.status === 307 ? opened : linkError(request, opened.status === 503 ? 503 : 404)
    }

    const answered = await bar.handle(request, adapter)
    if (answered) return answered

    const route = routes.route(pathname)
    if (!route) return null
    // A tab proves preview with its cookies here (no ticket): its hub is the request's perspective.
    const state = await preview(request)
    const name = state.enabled ? previewHubName(state.perspective) : null
    if (state.enabled && !name) {
      // Published (or raw) in preview has no hub: reads go straight to Sanity.
      if (route === 'socket' || route === 'events') {
        return new Response(null, {status: 204, headers: PRIVATE_HEADERS})
      }
      if (route === 'hub/stats' || route === 'hub/bench') {
        return Response.json(
          {
            hub: null,
            perspective: String(state.perspective),
            reason:
              'This perspective has no hub: reads go straight to Sanity. Switch the preview bar to Drafts or a release.',
          },
          {headers: PRIVATE_HEADERS},
        )
      }
    }
    return routes.handle(request, {fallbackHub: () => name})
  }

  return {
    /** The framework-neutral server (`createPreviewBar`), for its options and single handlers. */
    bar,
    /** The hub's routes (`createPreviewRoutes`); `handle` already answers them. */
    routes,
    /** This server's {@link VisualEditorAdapter}, for `bar.handle` and `bar.handleLink`. */
    adapter,
    /** The route the Studio turns preview on at. */
    enablePath,
    handle,
    preview,
    /** The bar page's data, or `null` outside preview (render a 404). */
    async loadBar(request: Request): Promise<PreviewBarData | null> {
      return bar.loadBar(await context(request))
    },
    /**
     * For reads in preview: this request's hub, or `null` (outside preview, on Published, or
     * without a hub binding). `await hub.query(query, params)` returns the result with unsaved
     * Studio edits; if the hub fails or times out, it reads Sanity directly instead.
     */
    async hub(request: Request): Promise<PreviewHub | null> {
      const state = await preview(request)
      const name = state.enabled ? previewHubName(state.perspective) : null
      const found = name ? hubFor(name) : null
      if (!found) return null
      const direct = client.withConfig({
        perspective: state.perspective,
        useCdn: false,
        stega: false,
      })
      return withHubFallback(found, (query, params) => direct.fetch(query, params))
    },
    /**
     * Marks a page rendered in preview `private, no-store`, so no shared cache keeps (or serves)
     * draft content. Pass every framework response through it.
     */
    async finalize(request: Request, response: Response): Promise<Response> {
      if (!(await preview(request)).enabled) return response
      const finalized = new Response(response.body, response)
      for (const [key, value] of Object.entries(PRIVATE_HEADERS)) finalized.headers.set(key, value)
      return finalized
    },
  }
}

export type WebVisualEditor = ReturnType<typeof createWebVisualEditor>
