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
 * cookie's lifetime to the link's, and marks the session so it can't mint links, but a recipient
 * who copies the cookie by hand keeps draft mode until the next build. See the README.
 */
import {cookies, draftMode, headers} from 'next/headers'
import {notFound, redirect} from 'next/navigation'

import type {validatePreviewUrl} from '@sanity/preview-url-secret'

import type {PreviewBarData} from '../core/data'
import {parsePerspective, PERSPECTIVE_COOKIE, serializePerspective} from '../core/perspective'
import {
  createPreviewBar,
  createPreviewHubClient,
  createLiveTicket,
  createPreviewRoutes,
  isRemotePreviewHub,
  previewHubName,
  type PreviewBar,
  type PreviewBarOptions,
  type PreviewClient,
  type PreviewContext,
  type PreviewHub,
  type PreviewHubFetcher,
  withHubLinks,
} from '../server'
import {LINK_SESSION_COOKIE} from '../server/link-session'

/** Next's draft mode cookie. */
const DRAFT_MODE_COOKIE = '__prerender_bypass'

export type NextPreviewBarOptions = {
  /** From `createPreviewBar` (`sanity-plugin-visual-editor/server`). */
  bar: PreviewBar
  /** A server Sanity client with a read token (e.g. `client.withConfig({token})`). */
  client: PreviewClient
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

  async function context(request: Request): Promise<PreviewContext> {
    const jar = await cookies()
    // The marker holds the link's expiry (seconds); a stale one doesn't count.
    const linkExpires = Number(jar.get(LINK_SESSION_COOKIE)?.value)
    return {
      request,
      previewEnabled: (await draftMode()).isEnabled,
      client,
      perspective: parsePerspective(jar.get(PERSPECTIVE_COOKIE)?.value),
      linkSession: Number.isFinite(linkExpires) && linkExpires * 1000 > Date.now(),
    }
  }

  /** A stand-in request for server components, which have headers but no `Request`. */
  async function currentRequest() {
    const list = await headers()
    const host = list.get('x-forwarded-host') ?? list.get('host') ?? 'localhost'
    const protocol =
      list.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https')
    return new Request(`${protocol}://${host}${basePath}`, {headers: list})
  }

  async function handle(request: Request, {params}: RouteContext) {
    const action = param((await params).action)
    if (request.method === 'GET' && action === 'document') {
      return bar.pageDocument(await context(request))
    }
    if (request.method === 'GET' && action === 'resolve') {
      return bar.resolveHref(await context(request))
    }
    if (request.method === 'POST') {
      switch (action) {
        case 'perspective':
          return bar.perspective(await context(request))
        case 'share':
          return bar.share(await context(request))
        case 'exit':
          // Draft mode's own cookie goes through Next, which merges it into the response.
          return bar.exit({request}, async () => {
            ;(await draftMode()).disable()
            ;(await cookies()).delete(LINK_SESSION_COOKIE)
          })
      }
    }
    return new Response('Not found', {status: 404})
  }

  return {
    /** `app/__visual-editor/[action]/route.ts`: `export const {GET, POST} = previewBar.handlers`. */
    handlers: {GET: handle, POST: handle},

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
  /** The hub is remote (`remotePreviewHub`): the tab asks for direct hub URLs first. */
  direct?: boolean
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
   * The realtime preview hub: its service binding on Cloudflare, e.g.
   * `() => getCloudflareContext().env.PREVIEW_HUB`, or `() => remotePreviewHub({url, secret})` on
   * Vercel, Netlify or Node (no Worker entry needed: tabs connect to the hub directly).
   * Without it (or when it returns `undefined`), there is no live preview: `live()` and `hub()`
   * return `null` and the site reads Sanity directly.
   */
  hub?: () => PreviewHubFetcher | undefined
  /**
   * Signs live tickets and the Studio's live-edit cookie; without it there is no live preview,
   * as without `hub`. The Worker entry (`createPreviewRoutes(...).upgrade`) must use the same value.
   */
  secret?: string | (() => string)
  /** The hub routes' base path. Default `/api/preview`. */
  routesPath?: string
}

/**
 * One-stop Next.js setup: the preview bar (`createPreviewBar` + `createNextPreviewBar`) and the
 * realtime preview hub. Route files re-export its handlers; see the README.
 */
export function createNextVisualEditor(options: NextVisualEditorOptions) {
  const {client, hub: hubBinding, secret, routesPath, ...barOptions} = options
  const bar = createNextPreviewBar({
    bar: createPreviewBar({...barOptions, links: withHubLinks(barOptions.links, hubBinding)}),
    client,
  })
  const getService = () => hubBinding?.()
  const {hubFor} = createPreviewHubClient(getService)
  const getSecret = () => (typeof secret === 'function' ? secret() : secret) ?? ''

  /** This request's hub name: draft mode on, a preview perspective, a hub binding and a secret. */
  async function requestHub(): Promise<string | null> {
    if (!hubBinding || !getService() || !getSecret()) return null
    if (!(await draftMode()).isEnabled) return null
    const perspective = parsePerspective((await cookies()).get(PERSPECTIVE_COOKIE)?.value)
    return previewHubName(perspective)
  }

  const routes = createPreviewRoutes({
    secret: getSecret,
    hub: getService,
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
     * For the root layout, in draft mode: `<PreviewBarHost live={await visualEditor.live()} />`.
     * A signed ticket for this request's hub, or `null` when there is nothing to follow
     * (no hub binding, draft mode off, or the Published perspective). Fresh on every render, so a
     * perspective switch (which refreshes the page) moves the tab to the new hub.
     */
    async live(): Promise<LiveTicket | null> {
      const name = await requestHub()
      if (!name) return null
      const ticket = await createLiveTicket(getSecret(), name)
      const rendered = `${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 8)}`
      return isRemotePreviewHub(getService())
        ? {ticket, rendered, direct: true}
        : {ticket, rendered}
    },

    /**
     * For Server Components' reads in draft mode: this request's hub, or `null` (read Sanity as
     * usual). `await hub.query(query, params)` returns the result, unsaved Studio edits included.
     */
    async hub(): Promise<PreviewHub | null> {
      const name = await requestHub()
      return name ? hubFor(name) : null
    },
  }
}

export type NextVisualEditor = ReturnType<typeof createNextVisualEditor>
