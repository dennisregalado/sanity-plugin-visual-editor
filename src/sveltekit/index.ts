/**
 * SvelteKit adapter, for sites using `@sanity/sveltekit`'s `handlePreviewMode` (the
 * `__sanity_preview` cookie and `event.locals.sanity`). `createSvelteKitVisualEditor(config)` is the
 * whole setup: its `handle` goes in `hooks.server.ts` and answers every route, and `loadBar` loads
 * the bar's page. See the README.
 *
 * The routes themselves are the framework-neutral server's (`createPreviewBar(...).handle`,
 * `createPreviewRoutes`); this file only supplies SvelteKit's preview state and cookies.
 *
 * Short links never hand out the preview secret: opening one sets a signed link-session cookie
 * that expires with the link, and `handle` turns preview on for it.
 */
import {error, redirect, type RequestEvent} from '@sveltejs/kit'
import {validatePreviewUrl} from '@sanity/preview-url-secret'

import type {PreviewBarData} from '../core/data'
import {
  parsePerspective,
  PERSPECTIVE_COOKIE,
  type PreviewPerspective,
  serializePerspective,
} from '../core/perspective'
import {STUDIO_PREVIEW_PARAM} from '../core/protocol'
import type {
  PreviewBar,
  PreviewBarOptions,
  PreviewClient,
  PreviewContext,
  PreviewHub,
  PreviewHubClientLike,
  PreviewHubFetcher,
  PreviewLinkErrorRenderer,
  PreviewModeSwitch,
  VisualEditorAdapter,
} from '../server'
import {
  createPreviewBar,
  createPreviewHubClient,
  createPreviewRoutes,
  deleteCookieHeader,
  previewHubName,
  PREVIEW_ROUTES_PATH,
  renderPreviewLinkErrorHtml,
  withHubFallback,
} from '../server'
import {previewCookieOptions, serializeCookie} from '../server/cookies'
import {LINK_SESSION_COOKIE, signLinkSession, verifyLinkSession} from '../server/link-session'

/** `handlePreviewMode`'s default preview cookie. */
export const SANITY_PREVIEW_COOKIE = '__sanity_preview'

/** What `@sanity/sveltekit` puts on `event.locals.sanity`. */
type SanityLocals = {
  previewEnabled: boolean
  client: PreviewClient
  previewPerspective?: unknown
}

/** What `previewBar.handle` adds to `event.locals`. */
type PreviewBarLocals = {
  sanity?: SanityLocals
  sanityPreviewBar?: {linkSession: boolean}
}

type Handle = (input: {
  event: RequestEvent
  resolve: (event: RequestEvent) => Response | Promise<Response>
}) => Response | Promise<Response>

function sanityLocals(event: RequestEvent): SanityLocals {
  const sanity = (event.locals as {sanity?: SanityLocals}).sanity
  if (!sanity) {
    throw new Error(
      'sanity-visual-editor: event.locals.sanity is missing; add @sanity/sveltekit handlePreviewMode to hooks.server.ts',
    )
  }
  return sanity
}

export type SvelteKitPreviewBarOptions = {
  /** From `createPreviewBar` (`sanity-plugin-visual-editor/server`). */
  bar: PreviewBar
  /** The `handlePreviewMode` secret, which is the `__sanity_preview` cookie's value. */
  previewSecret: string | (() => string)
  /**
   * The key that signs link-session cookies. Default: `previewSecret`, which every editor's
   * browser holds as its preview cookie; set a separate long random string so that holding the
   * preview cookie isn't enough to sign one.
   */
  signingSecret?: string | (() => string)
  /** Default `__sanity_preview`. */
  previewCookie?: string
  /** The cookie a short link leaves: signed, expiring with the link. Default `__sanity_preview_link`. */
  linkSessionCookie?: string
}

const PRIVATE_HEADERS = {'cache-control': 'private, no-store', 'x-robots-tag': 'noindex'}

function resolveSecret(secret: string | (() => string)) {
  return typeof secret === 'function' ? secret() : secret
}

/**
 * The SvelteKit {@link VisualEditorAdapter}, plus the handlers for sites that keep route files.
 * Most sites use `createSvelteKitVisualEditor`, which builds this and answers every route from
 * one `handle`.
 */
export function createSvelteKitPreviewBar(options: SvelteKitPreviewBarOptions) {
  const {bar} = options
  const previewCookie = options.previewCookie ?? SANITY_PREVIEW_COOKIE
  const linkSessionCookie = options.linkSessionCookie ?? LINK_SESSION_COOKIE
  const secret = () => resolveSecret(options.previewSecret)
  const signingSecret = () => resolveSecret(options.signingSecret ?? options.previewSecret)

  function context(event: RequestEvent): PreviewContext {
    const sanity = sanityLocals(event)
    return {
      request: event.request,
      previewEnabled: sanity.previewEnabled,
      client: sanity.client,
      perspective: parsePerspective(event.cookies.get(PERSPECTIVE_COOKIE)),
      linkSession: (event.locals as PreviewBarLocals).sanityPreviewBar?.linkSession === true,
    }
  }

  const disablePreview: PreviewModeSwitch = (headers, request) => {
    headers.append('set-cookie', deleteCookieHeader(request, previewCookie))
    headers.append('set-cookie', deleteCookieHeader(request, linkSessionCookie))
  }

  /** A short link turns preview on with the signed link-session cookie, never the preview secret. */
  const enablePreview: PreviewModeSwitch = async (headers, request, link) => {
    if (!link) return
    const maxAge = Math.floor((link.expiresAt - Date.now()) / 1000)
    headers.append(
      'set-cookie',
      serializeCookie(linkSessionCookie, await signLinkSession(signingSecret(), link.expiresAt), {
        ...previewCookieOptions(request),
        maxAge,
      }),
    )
  }

  /** This request's adapter for the framework-neutral server (`bar.handle`, `bar.handleLink`). */
  function adapter(event: RequestEvent): VisualEditorAdapter {
    return {context: () => context(event), enablePreview, disablePreview}
  }

  /**
   * Turns preview on for a live link session (the signed cookie a short link sets) and marks the
   * request so it can't mint links. Call once per request, before anything reads the preview state.
   */
  async function applyLinkSession(event: RequestEvent) {
    const sanity = (event.locals as PreviewBarLocals).sanity
    let linkSession = false
    if (sanity && !sanity.previewEnabled) {
      const value = event.cookies.get(linkSessionCookie)
      if (value && (await verifyLinkSession(signingSecret(), value)) !== null) {
        linkSession = true
        // What `handlePreviewMode` does for a valid preview cookie.
        sanity.previewEnabled = true
        sanity.client = sanity.client.withConfig({perspective: 'drafts', useCdn: false})
      }
    }
    ;(event.locals as PreviewBarLocals).sanityPreviewBar = {linkSession}
  }

  /**
   * `hooks.server.ts`: `sequence(handlePreviewMode(...), previewBar.handle)`. Turns preview on for
   * a live link session, then applies the perspective like `handlePreviewPerspective`, which it
   * replaces. Sites using `createSvelteKitVisualEditor` use its `handle` instead.
   */
  const handle: Handle = async ({event, resolve}) => {
    sanityLocals(event)
    await applyLinkSession(event)
    return handlePreviewPerspective({event, resolve})
  }

  return {
    handle,
    /** The underlying server bar instance. */
    bar,
    adapter,
    applyLinkSession,
    /** The configured bar base path (default `/__visual-editor`). */
    basePath: bar.options.basePath,
    /** The configured short preview link prefix (default `/p`). */
    linkRoute: bar.options.linkRoute,
    /** The preview cookie name (default `__sanity_preview`). */
    previewCookie,
    /** The signed cookie a short link leaves (default `__sanity_preview_link`). */
    linkSessionCookie,
    /** Resolves the configured preview secret. */
    getSecret: secret,
    /** Resolves the key that signs link sessions (`signingSecret`, else the preview secret). */
    getSigningSecret: signingSecret,
    /** `/__visual-editor/+page.server.ts`: `export const load = previewBar.loadBar`. */
    async loadBar(event: RequestEvent): Promise<PreviewBarData> {
      event.setHeaders(PRIVATE_HEADERS)
      const data = await bar.loadBar(context(event))
      if (!data) error(404, 'Not found')
      return data
    },
    /** `/__visual-editor/perspective/+server.ts`: `export const POST = previewBar.perspective`. */
    perspective: (event: RequestEvent) => bar.perspective(context(event)),
    /** `/__visual-editor/exit/+server.ts`: `export const POST = previewBar.exit`. */
    exit: (event: RequestEvent) => bar.exit({request: event.request}, disablePreview),
    /** `/__visual-editor/resolve/+server.ts`: `export const GET = previewBar.resolveHref`. */
    resolveHref: (event: RequestEvent) => bar.resolveHref(context(event)),
    /** `/__visual-editor/document/+server.ts`: `export const GET = previewBar.pageDocument`. */
    pageDocument: (event: RequestEvent) => bar.pageDocument(context(event)),
    /** `/__visual-editor/share/+server.ts`: `export const POST = previewBar.share`. */
    share: (event: RequestEvent) => bar.share(context(event)),
    /**
     * `/p/[code]/+page.server.ts`: `export const load = previewBar.openLink`, for sites that keep
     * their own `/p/` route (`handleLinks: false`). Redirects into preview, or throws 404/503 for
     * `+error.svelte` to render the expired-link page.
     */
    async openLink(event: RequestEvent & {params: {code?: string}}): Promise<never> {
      if (!(event.locals as PreviewBarLocals).sanityPreviewBar) {
        throw new Error(
          'sanity-visual-editor: short links need previewBar.handle (or the visual editor handle) in hooks.server.ts',
        )
      }
      event.setHeaders(PRIVATE_HEADERS)
      const result = await bar.resolveLink(event.params.code ?? '')
      if (result.status !== 200) {
        error(
          result.status,
          result.status === 404 ? 'Preview link not found' : 'Preview links are not configured',
        )
      }
      const {expiresAt} = result.link
      const maxAge = Math.floor((expiresAt - Date.now()) / 1000)
      if (maxAge <= 0) error(404, 'Preview link not found')
      const attributes = previewCookieOptions(event.url) as {
        path: string
        httpOnly: boolean
        secure: boolean
        sameSite: 'lax' | 'none'
      }
      event.cookies.set(linkSessionCookie, await signLinkSession(signingSecret(), expiresAt), {
        ...attributes,
        maxAge,
      })
      event.cookies.set(
        PERSPECTIVE_COOKIE,
        serializePerspective(result.link.perspective),
        attributes,
      )
      redirect(307, result.link.pathname)
    },
  }
}

export type SvelteKitPreviewBar = ReturnType<typeof createSvelteKitPreviewBar>

export type HandleVisualEditorLiveEditOptions = {
  /** Secret used to sign and verify the live-edit session cookie. */
  secret: string | (() => string)
  /** Server Sanity client used to validate preview secrets on session start. */
  client: Parameters<typeof validatePreviewUrl>[0]
  /** Resolve the preview hub for a perspective name (`drafts`, `rABC,drafts`). */
  hubFor: (name: string) => PreviewHub | null
  /** @deprecated Unused: the request's hub is found by name, through `hubFor`. */
  previewHub?: (client: PreviewHubClientLike) => PreviewHub | null
  /** Live-edit base path. Default `/api/preview/live-edit`. */
  liveEditPath?: string
  /** Realtime preview events long-poll path. Default `/api/preview/events`. */
  eventsPath?: string
  /** Realtime preview WebSocket path. Default `/api/preview/socket`. */
  socketPath?: string
  /** Debug hub prefix (`/stats` and `/bench`). Default `/api/preview/hub`. */
  debugPath?: string
  /** Cookie name for the live-edit session. Default `sanity-live-edit`. */
  cookieName?: string
  /** Max live-edit payload size in bytes. Default `1_000_000`. */
  maxBytes?: number
}

export type HandleVisualEditorOptions = {
  /** From `createSvelteKitPreviewBar`. */
  bar: SvelteKitPreviewBar
  /**
   * Published client used when `?studio-preview` suppresses preview mode on Studio thumbnail
   * iframes. Defaults to `sanity.client.withConfig({ perspective: 'published', useCdn: true })`.
   */
  publishedClient?: () => PreviewClient
  /** Realtime preview hub + Studio live-edit routes and WebSocket upgrades. */
  liveEdit?: HandleVisualEditorLiveEditOptions
  /**
   * Handle short preview links (`/p/<code>`) directly inside `handleVisualEditor`, eliminating
   * `src/routes/p/*`. Default `true`. Pass `false` to keep custom SvelteKit `/p/` route files.
   */
  handleLinks?: boolean
  /**
   * Custom renderer for expired or unavailable `/p/<code>` link screens (HTML string or `Response`).
   * Defaults to `renderPreviewLinkErrorHtml`.
   */
  renderLinkError?: PreviewLinkErrorRenderer
}

let warnedMissingLocals = false

/**
 * Single SvelteKit `Handle` that wires the entire Visual Editor server surface:
 * - Applies the perspective cookie (`handlePreviewPerspective`) and `?studio-preview` bypass.
 * - Handles `/p/<code>` short preview link redirects and customizable error HTML screens.
 * - Handles all `/__visual-editor/{perspective,exit,resolve,document,share}` endpoints.
 * - When `liveEdit` is configured, handles `/api/preview/{socket,events,live-edit,live-edit/session,live-edit/socket,hub/*}`
 *   including Cloudflare WebSocket `101` upgrades before `resolve()`.
 *
 * Place in `sequence(...)` right after `@sanity/sveltekit`'s `handlePreviewMode`. The routes are
 * the framework-neutral server's; this only gives them SvelteKit's preview state.
 */
export function handleVisualEditor(options: HandleVisualEditorOptions) {
  const {bar, publishedClient, liveEdit, renderLinkError} = options
  const handleLinks = options.handleLinks ?? true
  const server = bar.bar
  const routes = liveEdit
    ? createPreviewRoutes({
        secret: liveEdit.secret,
        client: liveEdit.client,
        hubFor: liveEdit.hubFor,
        paths: {
          liveEdit: liveEdit.liveEditPath,
          events: liveEdit.eventsPath,
          socket: liveEdit.socketPath,
          hub: liveEdit.debugPath,
        },
        cookieName: liveEdit.cookieName,
        maxBytes: liveEdit.maxBytes,
      })
    : null

  return async ({
    event,
    resolve,
  }: {
    event: RequestEvent
    resolve: (event: RequestEvent) => Response | Promise<Response>
  }): Promise<Response> => {
    const sanity = (event.locals as {sanity?: SanityLocals}).sanity
    if (!sanity && !warnedMissingLocals) {
      warnedMissingLocals = true
      console.warn(
        'sanity-visual-editor: event.locals.sanity is missing, so preview is off; add @sanity/sveltekit handlePreviewMode before the visual editor handle in hooks.server.ts',
      )
    }

    // 0. A live link session (the signed cookie a short link sets) turns preview on, marked so it
    // can't mint links. The preview secret never reaches a link's recipient.
    await bar.applyLinkSession(event)

    // 1. Apply perspective cookie or `?studio-preview` bypass to `event.locals.sanity`.
    if (sanity?.previewEnabled) {
      if (event.url.searchParams.has(STUDIO_PREVIEW_PARAM)) {
        sanity.previewEnabled = false
        sanity.client = publishedClient
          ? publishedClient()
          : sanity.client.withConfig({perspective: 'published', useCdn: true})
      } else {
        const perspective: PreviewPerspective = parsePerspective(
          event.cookies.get(PERSPECTIVE_COOKIE),
        )
        sanity.previewPerspective = perspective
        sanity.client = sanity.client.withConfig({perspective, stega: false})
      }
    }

    const adapter = bar.adapter(event)

    // 2. Short preview links (`/p/<code>`): set cookies + redirect, or render error HTML.
    if (handleLinks) {
      const opened = await server.handleLink(event.request, adapter)
      if (opened) {
        if (opened.status === 307) return opened
        const status = opened.status === 503 ? 503 : 404
        const expired = status === 404
        const {brand, studioPath} = server.options
        const rendered = renderLinkError
          ? await renderLinkError({status, expired, brand, studioPath, request: event.request})
          : renderPreviewLinkErrorHtml({expired, brand, studioPath})
        if (rendered instanceof Response) return rendered
        return new Response(rendered, {
          status,
          headers: {'content-type': 'text/html; charset=utf-8', ...PRIVATE_HEADERS},
        })
      }
    }

    // 3. Preview-bar JSON/action endpoints.
    const answered = await server.handle(event.request, adapter)
    if (answered) return answered

    // 4. Realtime preview hub & Studio live-edit endpoints (HTTP + WebSocket 101 upgrades).
    if (routes) {
      const route = routes.route(event.url.pathname)
      // A tab proves preview with its cookie here (no ticket): its hub is the request's perspective.
      const perspective = sanity?.previewEnabled
        ? (sanity.client as unknown as PreviewHubClientLike).config?.().perspective
        : null
      const hubName = sanity?.previewEnabled ? previewHubName(perspective) : null
      if (sanity?.previewEnabled && !hubName && route) {
        // Published (or raw) in preview has no hub: reads go straight to Sanity.
        if (route === 'socket' || route === 'events') {
          return new Response(null, {status: 204, headers: PRIVATE_HEADERS})
        }
        if (route === 'hub/stats' || route === 'hub/bench') {
          return Response.json(
            {
              hub: null,
              perspective: String(perspective ?? ''),
              reason:
                'This perspective has no hub: reads go straight to Sanity. Switch the preview bar to Drafts or a release.',
            },
            {headers: PRIVATE_HEADERS},
          )
        }
      }
      const response = await routes.handle(event.request, {fallbackHub: () => hubName})
      if (response) return response
    }

    return resolve(event)
  }
}

export type CreateSvelteKitVisualEditorOptions = PreviewBarOptions & {
  /**
   * The `handlePreviewMode` secret (the `__sanity_preview` cookie's value). Also signs link
   * sessions and the Studio's live-edit cookie unless `signingSecret` is set.
   */
  secret: string | (() => string)
  /**
   * A separate key for signing link sessions and the live-edit cookie: any long random string.
   * Recommended: the preview secret sits in every editor's browser as the preview cookie, so on
   * its own it also lets its holder sign those.
   */
  signingSecret?: string | (() => string)
  /** Default `__sanity_preview`. */
  previewCookie?: string
  /** Server Sanity client (for live-edit session validation and `?studio-preview` published client). */
  client?: Parameters<typeof validatePreviewUrl>[0] & PreviewClient
  /** Optional custom published client factory for `?studio-preview`. */
  publishedClient?: () => PreviewClient
  /** Cloudflare service binding getter (`() => env.PREVIEW_HUB`) for the realtime preview hub. */
  hub?: () => PreviewHubFetcher | undefined
  /**
   * The hub Worker's shared secret (its `PREVIEW_HUB_SECRET` var), sent with every call to it.
   * Set both or neither.
   */
  hubSecret?: string | (() => string | undefined)
  /** The hub routes' base path, as on Next.js. Default `/api/preview`. */
  routesPath?: string
  /** Single hub routes moved off `routesPath`, and the live-edit cookie's name and size limit. */
  liveEdit?: Omit<HandleVisualEditorLiveEditOptions, 'secret' | 'client' | 'hubFor' | 'previewHub'>
  /** Handle `/p/<code>` directly inside `handle`. Default `true`. */
  handleLinks?: boolean
  /** Custom renderer for expired/unavailable `/p/<code>` screens (HTML string or `Response`). */
  renderLinkError?: PreviewLinkErrorRenderer
}

/**
 * One-stop SvelteKit setup: the framework-neutral server (`createPreviewBar`,
 * `createPreviewRoutes`) behind one `handle` for `hooks.server.ts`.
 *
 * Returns `{ handle, loadBar, hub, previewHub, hubFor, openLink, bar }`.
 */
export function createSvelteKitVisualEditor(options: CreateSvelteKitVisualEditorOptions) {
  const {
    secret,
    signingSecret,
    previewCookie,
    client,
    publishedClient,
    hub,
    hubSecret,
    routesPath,
    liveEdit,
    handleLinks,
    renderLinkError,
    ...barOptions
  } = options
  const serverBar = createPreviewBar(barOptions)
  const kitBar = createSvelteKitPreviewBar({
    bar: serverBar,
    previewSecret: secret,
    signingSecret,
    previewCookie,
  })
  // MERGE: pass `{secret: hubSecret}` once the hub client takes options.
  void hubSecret
  const hubClient = createPreviewHubClient(hub ?? (() => undefined))
  const base = (routesPath ?? PREVIEW_ROUTES_PATH).replace(/\/+$/, '')

  /**
   * The hub for a Sanity client's perspective, or `null` (read Sanity as usual). Its `query`
   * falls back to the client itself when the hub can't answer, so a preview page still renders.
   */
  function previewHub(sanityClient: PreviewHubClientLike): PreviewHub | null {
    const found = hubClient.previewHub(sanityClient)
    const fetch = (sanityClient as Partial<PreviewClient>).fetch
    if (!found || typeof fetch !== 'function') return found
    return withHubFallback(found, (query, params) => fetch.call(sanityClient, query, params))
  }

  const handle = handleVisualEditor({
    bar: kitBar,
    publishedClient:
      publishedClient ??
      (client
        ? () => (client as PreviewClient).withConfig({perspective: 'published', useCdn: true})
        : undefined),
    liveEdit:
      client && hub
        ? {
            liveEditPath: `${base}/live-edit`,
            eventsPath: `${base}/events`,
            socketPath: `${base}/socket`,
            debugPath: `${base}/hub`,
            ...liveEdit,
            secret: signingSecret ?? secret,
            client,
            hubFor: hubClient.hubFor,
          }
        : undefined,
    handleLinks,
    renderLinkError,
  })

  return {
    handle,
    loadBar: kitBar.loadBar,
    openLink: kitBar.openLink,
    /**
     * This request's hub, as on Next.js: `await visualEditor.hub(event)?.query(query, params)`
     * returns the result with unsaved Studio edits, or `null` outside preview, on Published, or
     * without a hub binding.
     */
    hub(event: RequestEvent): PreviewHub | null {
      const sanity = (event.locals as {sanity?: SanityLocals}).sanity
      if (!sanity?.previewEnabled) return null
      return previewHub(sanity.client as unknown as PreviewHubClientLike)
    },
    hubFor: hubClient.hubFor,
    previewHub,
    bar: kitBar,
  }
}

/**
 * Applies the perspective cookie to `event.locals.sanity.client` in preview, without stega: preview
 * pages read clean strings (and the realtime preview hub, which has no source maps). Add it to
 * `sequence(...)` after `handlePreviewMode`. Typed structurally rather than as Kit's `Handle`,
 * which moved to `@sveltejs/kit/hooks` in Kit 3, so it fits both majors.
 */
export const handlePreviewPerspective = ({
  event,
  resolve,
}: {
  event: RequestEvent
  resolve: (event: RequestEvent) => Response | Promise<Response>
}) => {
  const sanity = (event.locals as {sanity?: SanityLocals}).sanity
  if (sanity?.previewEnabled) {
    const perspective: PreviewPerspective = parsePerspective(event.cookies.get(PERSPECTIVE_COOKIE))
    sanity.previewPerspective = perspective
    sanity.client = sanity.client.withConfig({perspective, stega: false})
  }
  return resolve(event)
}
