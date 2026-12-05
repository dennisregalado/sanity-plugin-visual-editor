/**
 * Next.js (App Router) adapter, for sites using `next-sanity`'s draft mode. Server side: route
 * handlers, the bar page's data, the short-link checks and the realtime preview hub. The client
 * components live in `sanity-plugin-visual-editor/next/client`. See the README for the routes.
 *
 * Live preview keeps Next's own model: Server Components fetch, and draft mode skips every cache.
 * In draft mode they read through the hub (`visualEditor.hub()`), which holds each result in
 * memory, Studio keystrokes included. The tab follows the hub over a WebSocket and calls
 * `router.refresh()` when a result it shows changes, so the Server Components run again and read
 * the new result. No `revalidateTag`: draft requests never touch the cache.
 *
 * Opening a short link takes two steps because a page can't set cookies while it renders:
 * `/p/[code]` checks the link (rendering the expired page with a 404 when it's gone) and redirects
 * live ones to `<basePath>/open/<code>`, a route handler that turns draft mode on and redirects to
 * the stored page.
 *
 * Draft mode is one cookie (`__prerender_bypass`) whose value is fixed per build, so a link's
 * recipient holds a value that turns draft mode on until the next deploy. `openLink` caps that
 * cookie's lifetime to the link's, but a recipient who copies the cookie by hand keeps draft mode
 * until the next build. See the README.
 *
 * Because that cookie is the same for everyone, it can't tell an editor from a link's recipient.
 * With a `secret`, editors are proven instead: `enableDraftMode` (the draft-mode route the Studio
 * calls with its preview secret) sets a signed editor-session cookie, and only a session holding
 * it can mint links.
 */
import {cookies, draftMode, headers} from 'next/headers'
import {notFound, redirect} from 'next/navigation'

import {validatePreviewUrl} from '@sanity/preview-url-secret'

import type {PreviewBarData} from '../core/data'
import {parsePerspective, PERSPECTIVE_COOKIE, serializePerspective} from '../core/perspective'
import {
  createPreviewBar,
  createPreviewHubClient,
  createLiveTicket,
  createPreviewRoutes,
  previewHubName,
  type PreviewBar,
  type PreviewBarOptions,
  type PreviewClient,
  type PreviewContext,
  type PreviewHub,
  type PreviewHubFetcher,
  type VisualEditorAdapter,
  withHubFallback,
} from '../server'
import {
  EDITOR_SESSION_COOKIE,
  EDITOR_SESSION_TTL_S,
  LINK_SESSION_COOKIE,
  signEditorSession,
  verifyEditorSession,
} from '../server/link-session'

/** Next's draft mode cookie. */
const DRAFT_MODE_COOKIE = '__prerender_bypass'

export type NextPreviewBarOptions = {
  /** From `createPreviewBar` (`sanity-plugin-visual-editor/server`). */
  bar: PreviewBar
  /** A server Sanity client with a read token (e.g. `client.withConfig({token})`). */
  client: PreviewClient
  /**
   * Signs the editor-session cookie. With it, minting a short link needs a session that turned
   * draft mode on through `enableDraftMode`; without it, any draft-mode session not opened from a
   * link can (the cookie that marks those can be deleted by its holder).
   */
  secret?: () => string
}

type RouteContext = {params: Promise<Record<string, string | string[] | undefined>>}

function param(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value
}

/** `next-sanity` and Next's draft mode use these attributes: `None; Secure` off localhost. */
function cookieOptions(secure: boolean) {
  return {httpOnly: true, path: '/', sameSite: secure ? 'none' : 'lax', secure} as const
}

export function createNextPreviewBar(options: NextPreviewBarOptions) {
  const {bar, client} = options
  const basePath = bar.options.basePath
  const secret = () => options.secret?.() ?? ''

  async function context(request: Request): Promise<PreviewContext> {
    const jar = await cookies()
    // The marker holds the link's expiry (seconds); a stale one doesn't count.
    const linkExpires = Number(jar.get(LINK_SESSION_COOKIE)?.value)
    const key = secret()
    return {
      request,
      previewEnabled: (await draftMode()).isEnabled,
      client,
      perspective: parsePerspective(jar.get(PERSPECTIVE_COOKIE)?.value),
      linkSession: Number.isFinite(linkExpires) && linkExpires * 1000 > Date.now(),
      // Draft mode's cookie is the same for everyone, so an editor is proven by the signed cookie.
      ...(key
        ? {editor: (await verifyEditorSession(key, jar.get(EDITOR_SESSION_COOKIE)?.value)) !== null}
        : {}),
    }
  }

  const adapter: VisualEditorAdapter = {
    context,
    // Draft mode's own cookie goes through Next, which merges it into the response.
    async disablePreview() {
      ;(await draftMode()).disable()
      const jar = await cookies()
      jar.delete(LINK_SESSION_COOKIE)
      jar.delete(EDITOR_SESSION_COOKIE)
    },
  }

  /** A stand-in request for server components, which have headers but no `Request`. */
  async function currentRequest() {
    const list = await headers()
    const host = list.get('x-forwarded-host') ?? list.get('host') ?? 'localhost'
    const protocol =
      list.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https')
    return new Request(`${protocol}://${host}${basePath}`, {headers: list})
  }

  /** The bar's endpoints are the framework-neutral server's; the action comes from the URL. */
  async function handle(request: Request, route?: RouteContext) {
    let target = request
    const url = new URL(request.url)
    const action = route ? param((await route.params).action) : undefined
    // A route file mounted somewhere other than `basePath` still names its action.
    if (action && url.pathname.replace(/\/+$/, '') !== `${basePath}/${action}`) {
      target = new Request(new URL(`${basePath}/${action}${url.search}`, url), request)
    }
    return (await bar.handle(target, adapter)) ?? new Response('Not found', {status: 404})
  }

  return {
    /** `app/__visual-editor/[action]/route.ts`: `export const {GET, POST} = previewBar.handlers`. */
    handlers: {GET: handle, POST: handle},
    /** The Next.js {@link VisualEditorAdapter}, for the framework-neutral server's `handle`. */
    adapter,
    cookieOptions,

    /**
     * `app/__visual-editor/page.tsx`: the bar's data, or a 404 outside draft mode. Pass it to
     * `<PreviewBarFrame data={…} />`.
     */
    async loadBar(): Promise<PreviewBarData> {
      const data = await bar.loadBar(await context(await currentRequest()))
      if (!data) notFound()
      return data
    },

    /**
     * `app/p/[code]/page.tsx`: redirects a live link to the open handler; calls `notFound()` for
     * an unknown, malformed or expired one (render `<PreviewLinkErrorFrame expired />` in that
     * segment's `not-found.tsx`). Returns `'unavailable'` when the store can't be read, for the
     * page to render `<PreviewLinkErrorFrame expired={false} />`.
     */
    async checkLink(code: string): Promise<'unavailable'> {
      const result = await bar.resolveLink(code)
      if (result.status === 200) redirect(`${basePath}/open/${code}`)
      if (result.status === 404) notFound()
      return 'unavailable'
    },

    /**
     * `app/__visual-editor/open/[code]/route.ts`: `export const GET = previewBar.openLink`. Turns
     * draft mode on until the link expires, marks the session as opened from a link (so it can't
     * mint links), sets the stored perspective and redirects to the stored page; a link that has
     * gone meanwhile goes back to `/p/<code>` for the expired page.
     */
    async openLink(request: Request, {params}: RouteContext): Promise<Response> {
      const code = param((await params).code) ?? ''
      const result = await bar.resolveLink(code)
      if (result.status !== 200) redirect(`${bar.options.linkRoute}${code}`)
      const {expiresAt} = result.link
      const maxAge = Math.floor((expiresAt - Date.now()) / 1000)
      if (maxAge <= 0) redirect(`${bar.options.linkRoute}${code}`)
      const secure = new URL(request.url).protocol === 'https:'
      const options = cookieOptions(secure)
      const jar = await cookies()
      const draft = await draftMode()
      // A recipient already in draft mode (an editor) keeps their own session, unmarked.
      if (!draft.isEnabled) {
        draft.enable()
        // `enable()` sets a session cookie; set it again with the link's lifetime. Its value is
        // fixed per build, so this bounds the browser's copy, not a copy taken by hand.
        const bypass = jar.get(DRAFT_MODE_COOKIE)?.value
        if (bypass) jar.set(DRAFT_MODE_COOKIE, bypass, {...options, maxAge})
        jar.set(LINK_SESSION_COOKIE, String(Math.floor(expiresAt / 1000)), {...options, maxAge})
      }
      jar.set(PERSPECTIVE_COOKIE, serializePerspective(result.link.perspective), options)
      redirect(result.link.pathname)
    },
  }
}

export type NextPreviewBar = ReturnType<typeof createNextPreviewBar>

/** What a draft-mode page hands its tab to follow the hub: see `PreviewBarHost`'s `live`. */
export type LiveTicket = {
  ticket: string
  /**
   * Different on every server render. The tab sees a new value when a refreshed page has
   * committed, which is when it may start the next refresh.
   */
  rendered?: string
}

export type NextVisualEditorOptions = PreviewBarOptions & {
  /** A server Sanity client with a read token (e.g. `client.withConfig({token})`). */
  client: PreviewClient & Parameters<typeof validatePreviewUrl>[0]
  /**
   * The realtime preview hub's service binding, e.g. `() => getCloudflareContext().env.PREVIEW_HUB`.
   * Without it (or when it returns `undefined`), there is no live preview: `live()` and `hub()`
   * return `null` and the site reads Sanity directly.
   */
  hub?: () => PreviewHubFetcher | undefined
  /**
   * Signs live tickets, the Studio's live-edit cookie and the editor session: any long random
   * string. Without it there is no live preview (as without `hub`), and short links can be minted
   * by any draft-mode session. The Worker entry (`createPreviewRoutes(...).upgrade`) must use the
   * same value.
   */
  secret?: string | (() => string)
  /**
   * The hub Worker's shared secret (its `PREVIEW_HUB_SECRET` var), sent with every call to it.
   * Set both or neither.
   */
  hubSecret?: string | (() => string | undefined)
  /** The hub routes' base path. Default `/api/preview`. */
  routesPath?: string
}

/**
 * One-stop Next.js setup: the preview bar (`createPreviewBar` + `createNextPreviewBar`) and the
 * realtime preview hub. Route files re-export its handlers; see the README.
 */
export function createNextVisualEditor(options: NextVisualEditorOptions) {
  const {client, hub: hubBinding, secret, hubSecret, routesPath, ...barOptions} = options
  const getSecret = () => (typeof secret === 'function' ? secret() : secret) ?? ''
  const bar = createNextPreviewBar({bar: createPreviewBar(barOptions), client, secret: getSecret})
  const getService = () => hubBinding?.()
  const {hubFor} = createPreviewHubClient(getService, {secret: hubSecret})
  if (barOptions.links && !secret) {
    console.warn(
      'sanity-visual-editor: short links are on without a `secret`, so any draft-mode session can mint them; set `secret` and use `enableDraftMode` for the draft-mode route',
    )
  }

  /** This request's hub name: draft mode on, a preview perspective, a hub binding and a secret. */
  async function requestHub(): Promise<string | null> {
    // Draft mode first: outside it (a prerender at build time included) the binding getter, which
    // may need a request context (OpenNext's `getCloudflareContext()`), is never called.
    if (!hubBinding || !(await draftMode()).isEnabled) return null
    if (!getService() || !getSecret()) return null
    const perspective = parsePerspective((await cookies()).get(PERSPECTIVE_COOKIE)?.value)
    return previewHubName(perspective)
  }

  const routes = createPreviewRoutes({
    secret: getSecret,
    hub: getService,
    hubSecret,
    client,
    basePath: routesPath,
    fallbackHub: requestHub,
  })

  async function handleRoute(request: Request) {
    return (await routes.handle(request)) ?? new Response('Not found', {status: 404})
  }

  return {
    ...bar,
    bar,

    /** `app/api/preview/[...path]/route.ts`: `export const {GET, POST} = visualEditor.routes`. */
    routes: {GET: handleRoute, POST: handleRoute},

    /**
     * The draft-mode route the Studio's `previewUrl.previewMode.enable` names, e.g.
     * `app/api/draft-mode/enable/route.ts`: `export const GET = visualEditor.enableDraftMode`.
     * In place of `next-sanity`'s `defineEnableDraftMode`: it checks the Studio's preview secret
     * the same way, turns draft mode on, and marks the session as an editor's (a signed cookie),
     * which minting short links requires.
     */
    async enableDraftMode(request: Request): Promise<Response> {
      const {isValid, redirectTo = '/'} = await validatePreviewUrl(client, request.url)
      if (!isValid) return new Response('Invalid secret', {status: 401})
      const options = bar.cookieOptions(new URL(request.url).protocol === 'https:')
      const jar = await cookies()
      const draft = await draftMode()
      if (!draft.isEnabled) draft.enable()
      // `enable()` sets a `Lax` cookie; the Studio frames the site, which needs `None; Secure`.
      const bypass = jar.get(DRAFT_MODE_COOKIE)?.value
      if (bypass && options.secure) jar.set(DRAFT_MODE_COOKIE, bypass, options)
      jar.delete(LINK_SESSION_COOKIE)
      if (getSecret()) {
        jar.set(EDITOR_SESSION_COOKIE, await signEditorSession(getSecret()), {
          ...options,
          maxAge: EDITOR_SESSION_TTL_S,
        })
      }
      redirect(redirectTo)
    },

    /**
     * For the root layout, in draft mode: `<PreviewBarHost live={await visualEditor.live()} />`.
     * A signed ticket for this request's hub, or `null` when there is nothing to follow
     * (no hub binding, draft mode off, or the Published perspective). Fresh on every render, so a
     * perspective switch (which refreshes the page) moves the tab to the new hub.
     */
    async live(): Promise<LiveTicket | null> {
      const name = await requestHub()
      if (!name) return null
      const rendered = `${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 8)}`
      return {ticket: await createLiveTicket(getSecret(), name), rendered}
    },

    /**
     * For Server Components' reads in draft mode: this request's hub, or `null` (read Sanity as
     * usual). `await hub.query(query, params)` returns the result, unsaved Studio edits included;
     * if the hub fails or times out, it reads Sanity directly instead.
     */
    async hub(): Promise<PreviewHub | null> {
      const name = await requestHub()
      const found = name ? hubFor(name) : null
      if (!found) return null
      // When the hub can't answer, the page still renders: from Sanity, in the same perspective.
      const perspective = parsePerspective((await cookies()).get(PERSPECTIVE_COOKIE)?.value)
      const direct = client.withConfig({perspective, useCdn: false, stega: false})
      return withHubFallback(found, (query, params) => direct.fetch(query, params))
    },
  }
}

export type NextVisualEditor = ReturnType<typeof createNextVisualEditor>
