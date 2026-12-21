/**
 * The Visual Editor's server side, framework-neutral: each handler takes a web `Request` plus the
 * request's preview state and returns a web `Response`. A framework adapter
 * (`sanity-plugin-visual-editor/sveltekit`, `/next`) is a {@link VisualEditorAdapter}: it supplies
 * that state and the one thing that differs per framework, turning preview mode on and off. Every
 * route is answered here, by `handle` and `handleLink`, so adapters share one implementation.
 */
import {fetchSharedAccessQuery} from '@sanity/preview-url-secret/constants'

import type {PreviewBarBrand, PreviewBarData} from '../core/data'
import {
  barLanguages,
  languageOfPath,
  type PreviewBarLocalization,
  swapLanguagePrefix,
} from '../core/languages'
import {type SearchConfig, searchKinds} from '../core/link-search'
import {
  activeReleases,
  DRAFTS,
  PERSPECTIVE_COOKIE,
  perspectiveStack,
  type PreviewPerspective,
  PUBLISHED,
  RELEASES_QUERY,
  type ReleaseDocument,
  releaseIdOf,
  serializePerspective,
  parsePerspective,
} from '../core/perspective'
import {
  assertLinkTtl,
  createPreviewLink,
  generatePreviewLinkCode,
  isPreviewLinkCode,
  normalizePreviewPathname,
  parsePreviewLinkValue,
  PREVIEW_LINK_ROUTE,
  previewLinkExpiry,
  PREVIEW_LINK_TTL_SECONDS,
  type PreviewLinkStore,
  previewLinkKey,
} from '../core/preview-links'
import {findPageDocumentRule, type PageDocumentRule} from '../core/page-documents'
import {DEFAULT_VISUAL_EDITOR_TOOL, PREVIEW_BAR_ROUTE} from '../core/protocol'
import {isSameOrigin} from './cookies'

export type PreviewBarOptions = {
  brand: PreviewBarBrand
  /** Where the embedded Studio lives. Default `/studio`. */
  studioPath?: string
  /**
   * The Visual Editor tool the bar's Edit button opens: its name in the Studio, as
   * `visualEditor({name})` set it. Default `visual-editor`; `false` for no Edit link. Set here, it
   * reaches the bar on every framework; the bar's client `visualEditor` option still overrides it.
   */
  visualEditorTool?: string | false
  /** The Sanity project ID for the workspace menu's links. Default: the client's `projectId`. */
  projectId?: string
  /** The bar's route. Default `/__visual-editor`. */
  basePath?: string
  /**
   * Which document each page shows: the Studio's `resolve.mainDocuments` list
   * (`defineDocuments([...])`). The Visual Editor tool asks the bar's `/document` route for it.
   */
  pageDocuments?: PageDocumentRule[]
  /** Link search; `false` or omitted hides the search button. */
  search?: SearchConfig | false
  /**
   * A site in several languages, one page per language: the bar gets a language menu that opens
   * the page in another language. Takes what `marketsLocalization(config)` from
   * `sanity-plugin-markets/core` returns. With `group`, `pageDocuments` and `search.types`, it
   * opens the page's translation at its own URL; otherwise the same path under the language's
   * prefix.
   */
  localization?: PreviewBarLocalization
  /**
   * Short expiring links; `false` or omitted keeps Sanity's own shared preview link (the page's URL
   * with the share secret in it).
   */
  links?:
    | {
        /** A store, or a function returning one per request (for runtime bindings such as KV). */
        store: PreviewLinkStore | (() => PreviewLinkStore)
        /** Route prefix the links open at. Default `/p/`. */
        route?: string
        /** Link lifetime in seconds: a whole number, at least 60 (Workers KV's minimum). Default 2 days. */
        ttlSeconds?: number
      }
    | false
}

/**
 * The slice of `@sanity/client`'s `SanityClient` the bar uses. Structural, so any client version
 * fits and the package carries none of its types.
 */
export type PreviewClient = {
  withConfig(config: {
    apiVersion?: string
    perspective?: PreviewPerspective | 'raw'
    useCdn?: boolean
    stega?: boolean
  }): PreviewClient
  fetch<R = unknown>(
    query: string,
    params?: Record<string, unknown>,
    options?: {tag?: string},
  ): Promise<R>
  /** `SanityClient#config()`, read for the project ID when `projectId` isn't set. */
  config?(): {projectId?: string}
}

/** The request's preview state, as the framework adapter knows it. */
export type PreviewContext = {
  request: Request
  /** Preview mode is on (the preview cookie, or Next.js draft mode, is valid). */
  previewEnabled: boolean
  /**
   * A server Sanity client with a read token. Its perspective doesn't matter: handlers set what
   * they need per query.
   */
  client: PreviewClient
  /** The perspective the request applies (the parsed perspective cookie). */
  perspective: PreviewPerspective
  /**
   * Preview mode came from opening a short link rather than from an editor (the adapter's
   * link-session cookie). Such sessions can't mint links of their own or switch perspective,
   * unless an editor session is present too (`editor: true` wins).
   */
  linkSession?: boolean
  /**
   * `false` when the adapter can tell editors apart and this session isn't a proven one (no valid
   * editor-session cookie). Such sessions can't mint links either. Omitted where the framework's
   * preview cookie already proves an editor.
   */
  editor?: boolean
}

/**
 * What a framework adapter supplies. Everything else (routing, validation, responses) is shared.
 *
 * ```ts
 * const adapter: VisualEditorAdapter = {
 *   context: (request) => ({request, client, previewEnabled: isPreview(request), perspective}),
 *   enablePreview: (headers, request, link) => headers.append('set-cookie', …),
 *   disablePreview: (headers, request) => headers.append('set-cookie', …),
 * }
 * const response = (await editor.handle(request, adapter)) ?? (await next(request))
 * ```
 */
export type VisualEditorAdapter = {
  /** The request's preview state. */
  context(request: Request): PreviewContext | Promise<PreviewContext>
  /** Turns preview on for a session opened from a short link, until `link.expiresAt`. */
  enablePreview?: PreviewModeSwitch
  /** Turns preview off (the bar's Exit). */
  disablePreview: PreviewModeSwitch
}

/**
 * Adds or removes the framework's preview cookie on a response (e.g. `__sanity_preview`). When
 * opening a short link, `link.expiresAt` (ms since the epoch) is when the link stops opening: the
 * preview cookie should not outlive it.
 */
export type PreviewModeSwitch = (
  headers: Headers,
  request: Request,
  link?: {expiresAt: number},
) => void | Promise<void>

const PRIVATE_HEADERS = {'cache-control': 'private, no-store', 'x-robots-tag': 'noindex'}

function json(body: unknown, init: ResponseInit = {}) {
  const headers = new Headers(init.headers)
  headers.set('content-type', 'application/json')
  for (const [key, value] of Object.entries(PRIVATE_HEADERS)) headers.set(key, value)
  return new Response(JSON.stringify(body), {...init, headers})
}

function status(code: number, message: string) {
  return json({message}, {status: code})
}

const sameOrigin = isSameOrigin

/**
 * `handlePreviewMode`'s cookie attributes: `SameSite=None; Secure` so the cookies also work inside
 * the Studio's Presentation iframe, `Lax` on plain-HTTP local development.
 */
export function previewCookieAttributes(request: Request) {
  const secure = new URL(request.url).protocol === 'https:'
  return secure ? 'Path=/; HttpOnly; SameSite=None; Secure' : 'Path=/; HttpOnly; SameSite=Lax'
}

export function setCookieHeader(request: Request, name: string, value: string) {
  return `${name}=${encodeURIComponent(value)}; ${previewCookieAttributes(request)}`
}

/**
 * Deletes a cookie with both `Max-Age=0` and a past `Expires`. Next.js rewrites a route handler's
 * `Set-Cookie` headers and drops `Max-Age=0` on the way, which left an empty session cookie behind;
 * `Expires` survives the rewrite.
 */
export function deleteCookieHeader(request: Request, name: string) {
  return `${name}=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; ${previewCookieAttributes(request)}`
}

/**
 * Every content release, read like the Studio's releases store: raw perspective, the API version
 * that introduced releases, no stega or CDN. The client's token needs read access to
 * `system.release` documents.
 */
export function fetchReleases(client: PreviewClient) {
  return client
    .withConfig({apiVersion: '2025-02-19', perspective: 'raw', useCdn: false, stega: false})
    .fetch<ReleaseDocument[] | null>(RELEASES_QUERY)
    .then((releases) => releases ?? [])
}

/**
 * A guest: preview came from opening a short link, and no editor session is present (an editor
 * session wins on the same browser). Guests see the page in the perspective they were sent and
 * can neither switch it nor mint links.
 */
function isLinkGuest(ctx: PreviewContext) {
  return ctx.linkSession === true && ctx.editor !== true
}

function rawClient(client: PreviewClient) {
  return client.withConfig({perspective: 'raw', useCdn: false, stega: false})
}

/**
 * The releases a guest's bar gets: only the one its perspective is on, for the badge's title and
 * the bar's tone. The rest of the release list (titles of unshipped work) stays on the server.
 */
function guestReleases(
  releases: ReleaseDocument[],
  perspective: PreviewPerspective,
  guest: boolean,
) {
  if (!guest) return releases
  const selected = Array.isArray(perspective) ? perspective[0] : null
  return releases.filter((release) => releaseIdOf(release) === selected)
}

export function createPreviewBar(options: PreviewBarOptions) {
  const studioPath = options.studioPath ?? '/studio'
  const visualEditorTool =
    options.visualEditorTool === false
      ? null
      : options.visualEditorTool || DEFAULT_VISUAL_EDITOR_TOOL
  const basePath = options.basePath ?? PREVIEW_BAR_ROUTE
  const search = options.search || null
  const links = options.links || null
  const linkRoute = links ? (links.route ?? PREVIEW_LINK_ROUTE) : PREVIEW_LINK_ROUTE
  const ttlSeconds = links ? assertLinkTtl(links.ttlSeconds ?? PREVIEW_LINK_TTL_SECONDS) : 0
  const languages = barLanguages(options.localization)

  function store() {
    if (!links) throw new Error('sanity-visual-editor: short links are not configured')
    return typeof links.store === 'function' ? links.store() : links.store
  }

  /** The bar page's data, or `null` outside preview (render a 404). */
  async function loadBar(ctx: PreviewContext): Promise<PreviewBarData | null> {
    if (!ctx.previewEnabled) return null
    const guest = isLinkGuest(ctx)
    const [releasesResult, shareSecretResult] = await Promise.allSettled([
      fetchReleases(ctx.client),
      // Presentation's "Share this preview" secret exists only while an editor has sharing on.
      // The bar only learns whether it exists; links are minted server-side. Guests can't share.
      links && !guest
        ? rawClient(ctx.client).fetch<string | null>(fetchSharedAccessQuery)
        : Promise.resolve(null),
    ])
    if (releasesResult.status === 'rejected') {
      console.error('sanity-visual-editor: could not load content releases', releasesResult.reason)
    }
    if (shareSecretResult.status === 'rejected') {
      console.error(
        'sanity-visual-editor: could not read the preview share secret',
        shareSecretResult.reason,
      )
    }
    return {
      brand: options.brand,
      studioPath,
      visualEditorTool,
      projectId: options.projectId ?? ctx.client.config?.().projectId ?? null,
      basePath,
      releases:
        releasesResult.status === 'fulfilled'
          ? guestReleases(activeReleases(releasesResult.value), ctx.perspective, guest)
          : [],
      releasesError: releasesResult.status === 'rejected',
      sharing: shareSecretResult.status === 'fulfilled' && Boolean(shareSecretResult.value),
      links: Boolean(links),
      perspective: serializePerspective(ctx.perspective),
      search: search ? searchKinds(search) : null,
      pageDocuments: Boolean(options.pageDocuments),
      guest,
      languages,
    }
  }

  /**
   * GET: `{ languages }`, the language menu's languages (for the Visual Editor tool's bar, whose
   * data comes from the Studio). GET `?path=&language=`: `{ href, translated }`, the page at
   * `path` in that language: its translation's own URL when it can be found (`translated: true`),
   * else the same path under the language's prefix.
   */
  async function language(ctx: PreviewContext): Promise<Response> {
    if (!ctx.previewEnabled || !languages) return status(404, 'Not found')
    const url = new URL(ctx.request.url)
    const id = url.searchParams.get('language')
    if (id === null) return json({languages})
    const target = languages.find((candidate) => candidate.id === id)
    if (!target) return status(400, 'Unknown language')
    const path = normalizePreviewPathname(url.searchParams.get('path') ?? '/')
    if (!path) return status(400, 'Invalid path')
    const from = languageOfPath(path, languages)
    if (from?.id === target.id) return json({href: path, translated: true})
    let href: string | null = null
    try {
      href = await translationHref(ctx, path, target.id)
    } catch (error) {
      console.error('sanity-visual-editor: could not find the page in another language', error)
    }
    return json({
      href: href ?? swapLanguagePrefix(path, from, target),
      translated: Boolean(href),
    })
  }

  /**
   * The URL of the translation of the document at `path`: the page's document (`pageDocuments`),
   * its version in `language` (`localization.group`), and that document's page (`search.types`,
   * as `/resolve` finds it). `null` when any of them is missing.
   */
  async function translationHref(ctx: PreviewContext, path: string, language: string) {
    const group = options.localization?.group
    const field = options.localization?.field ?? 'language'
    if (!group || !options.pageDocuments || !search) return null
    const rule = findPageDocumentRule(options.pageDocuments, path)
    if (!rule) return null
    const client = ctx.client.withConfig({
      perspective: ctx.perspective,
      stega: false,
      useCdn: false,
    })
    const translation = await client.fetch<{_id: string; _type: string} | null>(
      `*[${rule.filter}][0]{"group": ${group}}{
        "document": *[${group} == ^.group && ${field} == $visualEditorLanguage][0]{_id, _type}
      }.document`,
      {...rule.params, visualEditorLanguage: language},
      {tag: 'preview-bar.language'},
    )
    if (!translation) return null
    const type = search.types?.find((candidate) => candidate.type === translation._type)
    if (!type) return null
    const filter = type.filter ? ` && (${type.filter})` : ''
    const slug = await client.fetch<string | null>(
      `*[_id == $id${filter}][0]{"slug": ${type.fields.slug}}.slug`,
      {id: translation._id},
      {tag: 'preview-bar.language'},
    )
    return slug ? type.href(slug) : null
  }

  /**
   * POST `{ selected, excluded }`: sets the perspective cookie. The stack is built here from fresh
   * release data, so the client only names a layer to select and layers to hide.
   */
  async function perspective(ctx: PreviewContext): Promise<Response> {
    if (!ctx.previewEnabled) return status(404, 'Not found')
    if (!sameOrigin(ctx.request)) return status(403, 'Forbidden')
    if (isLinkGuest(ctx))
      return status(403, 'A preview link keeps the perspective it was shared in')
    const body = (await ctx.request.json().catch(() => ({}))) as {
      selected?: unknown
      excluded?: unknown
    }
    const selected = typeof body.selected === 'string' ? body.selected : DRAFTS
    // Published and Drafts are stacks of their own; only a release needs the release list (so a
    // token that can't read releases can still switch between the two).
    let releases: ReleaseDocument[] = []
    if (selected !== PUBLISHED && selected !== DRAFTS) {
      try {
        releases = activeReleases(await fetchReleases(ctx.client))
      } catch (error) {
        console.error('sanity-visual-editor: could not load content releases', error)
        return status(503, 'Could not load content releases')
      }
    }
    const releaseIds = releases.map(releaseIdOf)
    if (selected !== PUBLISHED && selected !== DRAFTS && !releaseIds.includes(selected)) {
      return status(400, 'Unknown perspective')
    }
    const excluded = Array.isArray(body.excluded)
      ? body.excluded.filter(
          (name): name is string =>
            typeof name === 'string' && (name === DRAFTS || releaseIds.includes(name)),
        )
      : []
    const stack = perspectiveStack({selected, releases, excluded})
    return json(
      {perspective: stack},
      {
        headers: {
          'set-cookie': setCookieHeader(
            ctx.request,
            PERSPECTIVE_COOKIE,
            serializePerspective(stack),
          ),
        },
      },
    )
  }

  /**
   * POST: ends preview mode in place. Clears the perspective cookie; `disablePreview` clears the
   * framework's preview cookie. The bar then asks the host to rerun its data, so no reload.
   */
  async function exit(
    ctx: Pick<PreviewContext, 'request'>,
    disablePreview: PreviewModeSwitch,
  ): Promise<Response> {
    if (!sameOrigin(ctx.request)) return status(403, 'Forbidden')
    const headers = new Headers(PRIVATE_HEADERS)
    headers.append('set-cookie', deleteCookieHeader(ctx.request, PERSPECTIVE_COOKIE))
    await disablePreview(headers, ctx.request)
    return new Response(null, {status: 204, headers})
  }

  /**
   * GET `?type=&id=`: `{ href }`, the page a document opens, for search results picked in the
   * Studio's own search (Studio layer). 404 for a type without a page or a document without a slug.
   */
  async function resolveHref(ctx: PreviewContext): Promise<Response> {
    if (!ctx.previewEnabled || !search) return status(404, 'Not found')
    const url = new URL(ctx.request.url)
    const type = search.types?.find((candidate) => candidate.type === url.searchParams.get('type'))
    const id = (url.searchParams.get('id') ?? '')
      .replace(/^drafts\./, '')
      .replace(/^versions\.[^.]+\./, '')
    if (!type || !/^[\w.-]{1,128}$/.test(id)) return status(404, 'Not found')
    const client = ctx.client.withConfig({
      perspective: ctx.perspective,
      stega: false,
      useCdn: false,
    })
    // The type's own filter too, so a document the site doesn't show (an archived product) has no
    // page here either.
    const filter = type.filter ? ` && (${type.filter})` : ''
    const slug = await client.fetch<string | null>(
      `*[_id == $id${filter}][0]{"slug": ${type.fields.slug}}.slug`,
      {id},
    )
    if (!slug) return status(404, 'No page for this document')
    return json({href: type.href(slug)})
  }

  /**
   * GET `?path=`: `{ document: { _id, _type, published, draft } | null }`, the document the page
   * at `path` shows, from `pageDocuments`. The ID is the published ID, whatever version the
   * perspective shows. `published` (`{ _updatedAt }`) and `draft` (`{ _createdAt, _updatedAt }`)
   * are those versions' timestamps, or `null` when there is none: the document pane's Published
   * and Draft chip tooltips.
   */
  async function pageDocument(ctx: PreviewContext): Promise<Response> {
    if (!ctx.previewEnabled || !options.pageDocuments) return status(404, 'Not found')
    const path = new URL(ctx.request.url).searchParams.get('path') ?? '/'
    const rule = findPageDocumentRule(options.pageDocuments, path)
    if (!rule) return json({document: null})
    const client = ctx.client.withConfig({
      perspective: ctx.perspective,
      stega: false,
      useCdn: false,
    })
    const document = await client.fetch<{_id: string; _type: string} | null>(
      `*[${rule.filter}][0]{_id, _type}`,
      rule.params,
      {tag: 'preview-bar.page-document'},
    )
    if (!document) return json({document: null})
    const id = document._id.replace(/^drafts\./, '').replace(/^versions\.[^.]+\./, '')
    const versions = await rawClient(ctx.client)
      .fetch<{
        published: {_updatedAt?: string} | null
        draft: {_createdAt?: string; _updatedAt?: string} | null
      }>(
        `{"published": *[_id == $id][0]{_updatedAt}, "draft": *[_id == $draft][0]{_createdAt, _updatedAt}}`,
        {id, draft: `drafts.${id}`},
        {tag: 'preview-bar.page-document-versions'},
      )
      .catch(() => ({published: null, draft: null}))
    return json({
      document: {
        _id: id,
        _type: document._type,
        published: versions.published,
        draft: versions.draft,
      },
    })
  }

  /**
   * POST `{ pathname }`: mints a short link while Presentation's "Share this preview" is on (409
   * when it is off). The store holds the page and perspective, never a secret. 403 for a session
   * opened from a short link: recipients can't hand out links of their own.
   */
  async function share(ctx: PreviewContext): Promise<Response> {
    if (!ctx.previewEnabled || !links) return status(404, 'Not found')
    if (!sameOrigin(ctx.request)) return status(403, 'Forbidden')
    if (isLinkGuest(ctx)) return status(403, 'Preview links can’t be shared from a preview link')
    if (ctx.editor === false) {
      return status(403, 'Sharing needs an editor session: open this page from the Studio')
    }
    const body = (await ctx.request.json().catch(() => ({}))) as {pathname?: unknown}
    const pathname = normalizePreviewPathname(body?.pathname)
    if (!pathname) return status(400, 'Invalid pathname')
    const shareSecret = await rawClient(ctx.client).fetch<string | null>(fetchSharedAccessQuery)
    if (!shareSecret) return status(409, 'Preview sharing is off')
    const link = createPreviewLink({
      code: generatePreviewLinkCode(),
      pathname,
      perspective: serializePerspective(ctx.perspective),
      ttlSeconds,
      route: linkRoute,
    })
    try {
      await store().put(link.key, link.value, link.ttlSeconds)
    } catch (err) {
      console.error('sanity-visual-editor: could not store a preview link', err)
      return status(503, 'Preview links are not configured')
    }
    return json({url: new URL(link.path, ctx.request.url).href, expiresAt: link.expiresAt})
  }

  /**
   * Opens `/p/<code>`: a 307 to the stored page with the perspective cookie and, through
   * `enablePreview`, the framework's preview cookie. 404 for an unknown, malformed or expired
   * code; 503 when the store can't be read. Render your expired-link page for those two.
   */
  async function openLink(
    request: Request,
    code: string,
    enablePreview: PreviewModeSwitch,
  ): Promise<Response> {
    const result = await resolveLink(code)
    if (result.status !== 200) {
      return status(result.status, result.status === 404 ? 'Preview link not found' : 'Unavailable')
    }
    const {link} = result
    const headers = new Headers(PRIVATE_HEADERS)
    headers.set('location', link.pathname)
    headers.append(
      'set-cookie',
      setCookieHeader(request, PERSPECTIVE_COOKIE, serializePerspective(link.perspective)),
    )
    await enablePreview(headers, request, {expiresAt: link.expiresAt})
    return new Response(null, {status: 307, headers})
  }

  /**
   * Looks a short link up: `200` with the stored page, perspective and expiry (ms since the
   * epoch), `404` for an unknown, malformed or expired code, `503` when the store can't be read.
   * Expiry is checked here too (`createdAt` + `ttlSeconds`), so a store that ignores the TTL
   * doesn't make links permanent. For adapters that set cookies through their framework's own
   * API; `openLink` builds the whole response.
   */
  async function resolveLink(code: string): Promise<
    | {
        status: 200
        link: {pathname: string; perspective: PreviewPerspective; expiresAt: number}
      }
    | {status: 404 | 503}
  > {
    if (!links || !isPreviewLinkCode(code)) return {status: 404}
    let stored: unknown
    try {
      stored = await store().get(previewLinkKey(code))
    } catch (err) {
      console.error('sanity-visual-editor: could not read a preview link', err)
      return {status: 503}
    }
    const link = parsePreviewLinkValue(stored)
    if (!link) return {status: 404}
    // A `createdAt` in the future (beyond a minute of clock skew) isn't one we wrote.
    const now = Date.now()
    const expiresAt = previewLinkExpiry(link, ttlSeconds)
    if (expiresAt === null || expiresAt <= now || expiresAt > now + ttlSeconds * 1000 + 60_000) {
      return {status: 404}
    }
    return {
      status: 200,
      link: {pathname: link.pathname, perspective: parsePerspective(link.perspective), expiresAt},
    }
  }

  const base = basePath.replace(/\/+$/, '')
  const linkBase = linkRoute.replace(/\/+$/, '')

  /**
   * Answers the bar's endpoints (`<basePath>/{perspective,exit,share,resolve,document}`), or
   * returns `null` for any other request, which then goes to the framework. The bar's page itself
   * (`<basePath>`) is the framework's to render, from `loadBar`.
   */
  async function handle(request: Request, adapter: VisualEditorAdapter): Promise<Response | null> {
    const {pathname} = new URL(request.url)
    if (!pathname.startsWith(`${base}/`)) return null
    const action = pathname.slice(base.length + 1).replace(/\/+$/, '')
    if (request.method === 'GET') {
      if (action === 'resolve') return resolveHref(await adapter.context(request))
      if (action === 'document') return pageDocument(await adapter.context(request))
      if (action === 'language') return language(await adapter.context(request))
    } else if (request.method === 'POST') {
      if (action === 'perspective') return perspective(await adapter.context(request))
      if (action === 'share') return share(await adapter.context(request))
      if (action === 'exit') return exit({request}, adapter.disablePreview)
    }
    return null
  }

  /**
   * Answers `GET <linkRoute><code>`: the redirect into preview (through the adapter's
   * `enablePreview`), a `404`/`503` JSON response for a link that is gone or can't be read (render
   * your own page for those, e.g. `renderPreviewLinkErrorHtml`), or `null` for any other request.
   */
  async function handleLink(
    request: Request,
    adapter: Pick<VisualEditorAdapter, 'enablePreview'>,
  ): Promise<Response | null> {
    if (!links || request.method !== 'GET' || !adapter.enablePreview) return null
    const {pathname} = new URL(request.url)
    if (!pathname.startsWith(`${linkBase}/`)) return null
    const code = pathname.slice(linkBase.length + 1)
    if (!code || code.includes('/')) return null
    return openLink(request, code, adapter.enablePreview)
  }

  return {
    options: {...options, studioPath, basePath, linkRoute},
    handle,
    handleLink,
    resolveLink,
    loadBar,
    perspective,
    exit,
    resolveHref,
    pageDocument,
    language,
    share,
    openLink,
  }
}

export type PreviewBar = ReturnType<typeof createPreviewBar>

/** The framework-neutral server: `createPreviewBar` under the package's name. */
export const createVisualEditor = createPreviewBar
export type VisualEditor = PreviewBar
export type VisualEditorOptions = PreviewBarOptions

export {kvStore, memoryStore} from '../core/preview-links'
export {
  EDITOR_SESSION_COOKIE,
  EDITOR_SESSION_TTL_S,
  LINK_SESSION_COOKIE,
  signEditorSession,
  signLinkSession,
  verifyEditorSession,
  verifyLinkSession,
} from './link-session'
export {
  isSameOrigin,
  previewCookieOptions,
  readCookie,
  serializeCookie,
  type CookieOptions,
} from './cookies'
export {withHubFallback} from './hub-fallback'
export type {KVNamespaceLike, PreviewLinkStore} from '../core/preview-links'
export type {SearchConfig, SearchDocumentType, SearchRoute} from '../core/link-search'
export type {PreviewBarLanguage, PreviewBarLocalization} from '../core/languages'
export type {PreviewBarBrand, PreviewBarData} from '../core/data'
export * from './preview-hub'
export * from './preview-routes'
export * from './link-error-html'
export * from './visual-editor-handler'
