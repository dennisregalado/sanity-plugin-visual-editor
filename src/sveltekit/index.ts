/**
 * SvelteKit adapter, for sites using `@sanity/sveltekit`'s `handlePreviewMode` (the
 * `__sanity_preview` cookie and `event.locals.sanity`). Each route file re-exports one handler; see
 * the README for the full set.
 *
 * Short links never hand out the preview secret: opening one sets a signed link-session cookie
 * that expires with the link, and `previewBar.handle` turns preview on for it.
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
  PreviewHubClientLike,
  PreviewHubFetcher,
  PreviewLinkErrorRenderer,
  PreviewModeSwitch,
} from '../server'
import {
  createPreviewBar,
  createPreviewHubClient,
  createPreviewRoutes,
  isRemotePreviewHub,
  previewHubName,
  deleteCookieHeader,
  renderPreviewLinkErrorHtml,
  withHubLinks,
} from '../server'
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
  /**
   * The `handlePreviewMode` secret, which is the `__sanity_preview` cookie's value. Also the key
   * that signs link-session cookies; it never reaches a link's recipient.
   */
  previewSecret: string | (() => string)
  /** Default `__sanity_preview`. */
  previewCookie?: string
  /** The cookie a short link leaves: signed, expiring with the link. Default `__sanity_preview_link`. */
  linkSessionCookie?: string
}

export function createSvelteKitPreviewBar(options: SvelteKitPreviewBarOptions) {
  const {bar} = options
  const previewCookie = options.previewCookie ?? SANITY_PREVIEW_COOKIE
  const linkSessionCookie = options.linkSessionCookie ?? LINK_SESSION_COOKIE
  const secret = () =>
    typeof options.previewSecret === 'function' ? options.previewSecret() : options.previewSecret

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

  function cookieAttributes(event: RequestEvent) {
    const secure = event.url.protocol === 'https:'
    return {
      httpOnly: true,
      path: '/',
      sameSite: secure ? 'none' : 'lax',
      secure,
    } as const
  }

  /**
   * `hooks.server.ts`: `sequence(handlePreviewMode(...), previewBar.handle)`. Turns preview on for
   * a live link session (the signed cookie a short link sets), marks it so it can't mint links,
   * then applies the perspective like `handlePreviewPerspective`, which it replaces.
   */
  const handle: Handle = async ({event, resolve}) => {
    const sanity = sanityLocals(event)
    let linkSession = false
    if (!sanity.previewEnabled) {
      const value = event.cookies.get(linkSessionCookie)
      if (value && (await verifyLinkSession(secret(), value)) !== null) {
        linkSession = true
        // What `handlePreviewMode` does for a valid preview cookie.
        sanity.previewEnabled = true
        sanity.client = sanity.client.withConfig({perspective: 'drafts', useCdn: false})
      }
    }
    ;(event.locals as PreviewBarLocals).sanityPreviewBar = {linkSession}
    return handlePreviewPerspective({event, resolve})
  }

  return {
    handle,
    /** The underlying server bar instance. */
    bar,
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
    /** `/__visual-editor/+page.server.ts`: `export const load = previewBar.loadBar`. */
    async loadBar(event: RequestEvent): Promise<PreviewBarData> {
      event.setHeaders({'cache-control': 'private, no-store', 'x-robots-tag': 'noindex'})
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
     * `/p/[code]/+page.server.ts`: `export const load = previewBar.openLink`. Redirects into
     * preview, or throws 404/503 for `+error.svelte` to render the expired-link page. Preview
     * comes from a signed link-session cookie that expires with the link (never the preview
     * secret), so it needs `previewBar.handle` in `hooks.server.ts`.
     */
    async openLink(event: RequestEvent & {params: {code?: string}}): Promise<never> {
      if (!(event.locals as PreviewBarLocals).sanityPreviewBar) {
        throw new Error(
          'sanity-visual-editor: short links need previewBar.handle in hooks.server.ts (in place of handlePreviewPerspective)',
        )
      }
      event.setHeaders({'cache-control': 'private, no-store', 'x-robots-tag': 'noindex'})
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
      const attributes = cookieAttributes(event)
      event.cookies.set(linkSessionCookie, await signLinkSession(secret(), expiresAt), {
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
  /** Signs and verifies the live-edit session cookie. */
  secret: string | (() => string)
  /** Server Sanity client used to validate preview secrets on session start. */
  client: Parameters<typeof validatePreviewUrl>[0]
  /** The hub: a service binding (`() => env.PREVIEW_HUB`) or `() => remotePreviewHub(...)`. */
  hub: () => PreviewHubFetcher | undefined
  /**
   * Base path of the hub routes (`createPreviewRoutes`): `socket`, `events`, `live-edit`,
   * `live-edit/session`, `live-edit/socket`, `hub/{stats,bench}`. Default `/api/preview`, which the
   * browser and the Studio plugin expect.
   */
  basePath?: string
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

function formatSetCookie(
  name: string,
  value: string,
  opts: {
    path: string
    httpOnly: boolean
    sameSite: 'lax' | 'strict' | 'none'
    secure: boolean
    maxAge?: number
  },
): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${opts.path}`]
  if (opts.maxAge !== undefined) parts.push(`Max-Age=${opts.maxAge}`)
  if (opts.httpOnly) parts.push('HttpOnly')
  if (opts.secure) parts.push('Secure')
  parts.push(`SameSite=${opts.sameSite.charAt(0).toUpperCase()}${opts.sameSite.slice(1)}`)
  return parts.join('; ')
}

/**
 * Single SvelteKit `Handle` (Better Auth style) that wires the entire Visual Editor server surface:
 * - Applies the perspective cookie (`handlePreviewPerspective`) and `?studio-preview` bypass.
 * - Handles `/p/<code>` short preview link redirects and customizable error HTML screens.
 * - Handles all `/__visual-editor/{perspective,exit,resolve,document,share}` endpoints.
 * - When `liveEdit` is configured, handles the hub routes (`createPreviewRoutes`):
 *   `/api/preview/{socket,events,live-edit,live-edit/session,live-edit/socket,hub/*}`, including
 *   Cloudflare WebSocket `101` upgrades before `resolve()` and, for a remote hub, direct URLs.
 *
 * Place in `sequence(...)` right after `@sanity/sveltekit`'s `handlePreviewMode`.
 */
export function handleVisualEditor(options: HandleVisualEditorOptions) {
  const {bar, publishedClient, liveEdit, renderLinkError} = options
  const handleLinks = options.handleLinks ?? true
  const barBase = bar.basePath.replace(/\/+$/, '')
  const linkBase = bar.linkRoute.replace(/\/+$/, '')
  // A tab's hub comes from this request's preview state (no live ticket needed): set per request
  // just before the routes run.
  const tabHubs = new WeakMap<Request, string | null>()
  const routes = liveEdit
    ? createPreviewRoutes({
        secret: liveEdit.secret,
        hub: liveEdit.hub,
        client: liveEdit.client,
        basePath: liveEdit.basePath,
        maxBytes: liveEdit.maxBytes,
        fallbackHub: (request) => tabHubs.get(request) ?? null,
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
    const {pathname} = event.url
    const method = event.request.method

    // 0. A live link session (the signed cookie a short link sets) turns preview on, marked so it
    // can't mint links. The preview secret never reaches a link's recipient.
    let linkSession = false
    if (sanity && !sanity.previewEnabled) {
      const value = event.cookies.get(bar.linkSessionCookie)
      if (value && (await verifyLinkSession(bar.getSecret(), value)) !== null) {
        linkSession = true
        sanity.previewEnabled = true
        sanity.client = sanity.client.withConfig({perspective: 'drafts', useCdn: false})
      }
    }
    ;(event.locals as PreviewBarLocals).sanityPreviewBar = {linkSession}

    // 1. Apply perspective cookie or `?studio-preview` bypass to `event.locals.sanity`.
    if (sanity?.previewEnabled) {
      if (event.url.searchParams.has(STUDIO_PREVIEW_PARAM)) {
        sanity.previewEnabled = false
        sanity.client = publishedClient
          ? publishedClient()
          : (
              sanity.client as PreviewClient & {
                withConfig(c: Record<string, unknown>): PreviewClient
              }
            ).withConfig({
              perspective: 'published',
              useCdn: true,
            })
      } else {
        const perspective: PreviewPerspective = parsePerspective(
          event.cookies.get(PERSPECTIVE_COOKIE),
        )
        sanity.previewPerspective = perspective
        sanity.client = sanity.client.withConfig({perspective, stega: false})
      }
    }

    // 2. Short preview links (`/p/<code>`): set cookies + redirect, or render error HTML.
    if (handleLinks && method === 'GET' && pathname.startsWith(`${linkBase}/`)) {
      const code = pathname.slice(linkBase.length + 1)
      if (code && !code.includes('/')) {
        const result = await bar.bar.resolveLink(code)
        const maxAge =
          result.status === 200 ? Math.floor((result.link.expiresAt - Date.now()) / 1000) : 0
        if (result.status === 200 && maxAge > 0) {
          const secure = event.url.protocol === 'https:'
          const attrs = {
            httpOnly: true,
            path: '/',
            sameSite: secure ? ('none' as const) : ('lax' as const),
            secure,
          }
          const headers = new Headers({
            location: result.link.pathname,
            'cache-control': 'private, no-store',
            'x-robots-tag': 'noindex',
          })
          // Responses returned directly from `handle` bypass `resolve()`, so attach Set-Cookie directly.
          headers.append(
            'set-cookie',
            formatSetCookie(
              bar.linkSessionCookie,
              await signLinkSession(bar.getSecret(), result.link.expiresAt),
              {...attrs, maxAge},
            ),
          )
          headers.append(
            'set-cookie',
            formatSetCookie(
              PERSPECTIVE_COOKIE,
              serializePerspective(result.link.perspective),
              attrs,
            ),
          )
          return new Response(null, {status: 307, headers})
        }
        const status = result.status === 200 ? 404 : result.status
        const expired = status === 404
        const rendered = renderLinkError
          ? await renderLinkError({
              status,
              expired,
              brand: bar.bar.options.brand,
              studioPath: bar.bar.options.studioPath,
              request: event.request,
            })
          : renderPreviewLinkErrorHtml({
              expired,
              brand: bar.bar.options.brand,
              studioPath: bar.bar.options.studioPath,
            })
        if (rendered instanceof Response) return rendered
        return new Response(rendered, {
          status,
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'private, no-store',
            'x-robots-tag': 'noindex',
          },
        })
      }
    }

    // 3. Preview-bar JSON/action endpoints.
    if (pathname === `${barBase}/perspective` && method === 'POST') return bar.perspective(event)
    if (pathname === `${barBase}/exit` && method === 'POST') return bar.exit(event)
    if (pathname === `${barBase}/resolve` && method === 'GET') return bar.resolveHref(event)
    if (pathname === `${barBase}/document` && method === 'GET') return bar.pageDocument(event)
    if (pathname === `${barBase}/share` && method === 'POST') return bar.share(event)

    // 3. Realtime preview hub & Studio live-edit endpoints (HTTP + WebSocket 101 upgrades).
    if (routes) {
      tabHubs.set(
        event.request,
        sanity?.previewEnabled
          ? previewHubName(
              sanity.previewPerspective ??
                (sanity.client as Partial<PreviewHubClientLike>).config?.().perspective,
            )
          : null,
      )
      const response = await routes.handle(event.request)
      if (response) return response
    }

    return resolve(event)
  }
}

/**
 * What `visualEditor.props(event)` hands the root layout, for `<VisualEditor />`
 * (`sanity-plugin-visual-editor/sveltekit/client`). Serializable.
 */
export type SvelteKitVisualEditorProps = {
  /** Preview mode is on for this request. */
  enabled: boolean
  /** The bar's route. */
  basePath?: string
  /** The hub is remote (`remotePreviewHub`): the browser asks for hub URLs before its socket. */
  direct?: boolean
  /** The hub's socket route, when `liveEdit.basePath` moved it from `/api/preview`. */
  socketPath?: string
  /** The hub's long-poll route, when `liveEdit.basePath` moved it. */
  eventsPath?: string
  /** `false` with no `hub`: there is nothing to follow. */
  live?: boolean
}

export type CreateSvelteKitVisualEditorOptions = PreviewBarOptions & {
  /** Shared preview secret (used for both `__sanity_preview` cookie and live-edit session HMAC). */
  secret: string | (() => string)
  /** Default `__sanity_preview`. */
  previewCookie?: string
  /** Server Sanity client (for live-edit session validation and `?studio-preview` published client). */
  client?: Parameters<typeof validatePreviewUrl>[0] & PreviewClient
  /** Optional custom published client factory for `?studio-preview`. */
  publishedClient?: () => PreviewClient
  /** Cloudflare service binding getter (`() => env.PREVIEW_HUB`) for the realtime preview hub. */
  hub?: () => PreviewHubFetcher | undefined
  /** Extra live-edit path/cookie overrides (only needed if using non-default paths). */
  liveEdit?: Omit<HandleVisualEditorLiveEditOptions, 'secret' | 'client' | 'hub'>
  /** Handle `/p/<code>` directly inside `handle`. Default `true`. */
  handleLinks?: boolean
  /** Custom renderer for expired/unavailable `/p/<code>` screens (HTML string or `Response`). */
  renderLinkError?: PreviewLinkErrorRenderer
}

/**
 * One-stop SvelteKit setup: combines `createPreviewBar`, `createSvelteKitPreviewBar`,
 * `createPreviewHubClient`, and `handleVisualEditor` into a single config object.
 *
 * Returns `{ handle, loadBar, props, openLink, hubFor, previewHub, bar }`.
 */
export function createSvelteKitVisualEditor(options: CreateSvelteKitVisualEditorOptions) {
  const {
    secret,
    previewCookie,
    client,
    publishedClient,
    hub,
    liveEdit,
    handleLinks,
    renderLinkError,
    ...barOptions
  } = options
  const serverBar = createPreviewBar({...barOptions, links: withHubLinks(barOptions.links, hub)})
  const kitBar = createSvelteKitPreviewBar({
    bar: serverBar,
    previewSecret: secret,
    previewCookie,
  })
  const {hubFor, previewHub} = createPreviewHubClient(hub ?? (() => undefined))
  const handle = handleVisualEditor({
    bar: kitBar,
    publishedClient:
      publishedClient ??
      (client
        ? () =>
            (
              client as PreviewClient & {withConfig(c: Record<string, unknown>): PreviewClient}
            ).withConfig({perspective: 'published', useCdn: true})
        : undefined),
    liveEdit: client && hub ? {...liveEdit, secret, client, hub} : undefined,
    handleLinks,
    renderLinkError,
  })

  const live = Boolean(client && hub)
  const hubBase = liveEdit?.basePath?.replace(/\/+$/, '')
  const paths =
    hubBase && hubBase !== '/api/preview'
      ? {socketPath: `${hubBase}/socket`, eventsPath: `${hubBase}/events`}
      : {}

  return {
    handle,
    loadBar: kitBar.loadBar,
    /**
     * For the root `+layout.server.ts`: `export const load = (event) => ({visualEditor:
     * visualEditor.props(event)})`. `<VisualEditor />` reads it from `page.data.visualEditor`.
     * Reads the preview state `handle` left on `event.locals`.
     */
    props(event: RequestEvent): SvelteKitVisualEditorProps {
      const sanity = (event.locals as {sanity?: SanityLocals}).sanity
      return {
        enabled: sanity?.previewEnabled === true,
        basePath: kitBar.basePath,
        ...(live ? (isRemotePreviewHub(hub?.()) ? {direct: true} : {}) : {live: false}),
        ...(live ? paths : {}),
      }
    },
    openLink: kitBar.openLink,
    hubFor,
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
