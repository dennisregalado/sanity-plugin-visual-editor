import {fetchSharedAccessQuery} from '@sanity/preview-url-secret/constants'
import {beforeEach, describe, expect, test, vi} from 'vitest'

const validation = vi.hoisted(() => ({
  result: {isValid: false} as {
    isValid: boolean
    redirectTo?: string
    studioPreviewPerspective?: string | null
  },
}))
vi.mock('@sanity/preview-url-secret', () => ({
  validatePreviewUrl: vi.fn(async () => validation.result),
}))

import {RELEASES_QUERY} from '../src/core/perspective'
import {createPreviewLink, generatePreviewLinkCode, memoryStore} from '../src/core/preview-links'
import {verifyHubToken} from '../src/core/hub-auth'
import {createReactRouterVisualEditor} from '../src/react-router'
import {
  createVisualEditorHandler,
  remotePreviewHub,
  signLinkSession,
  signPreviewSession,
  verifyLinkSession,
  verifyPreviewSession,
  type PreviewHubFetcher,
  type VisualEditorHandlerOptions,
} from '../src/server'

const ORIGIN = 'https://shop.example'
const SECRET = 'preview-secret'

type Config = Record<string, unknown>

/** A client that records the config it was given; `fetch` answers by query. */
function fakeClient(config: Config = {}): any {
  return {
    config: () => config,
    withConfig: (next: Config) => fakeClient({...config, ...next}),
    fetch: vi.fn(async (query: string) => {
      if (query === RELEASES_QUERY) return []
      if (query === fetchSharedAccessQuery) return 'share-secret'
      return {query, config}
    }),
  }
}

function handler(overrides: Partial<VisualEditorHandlerOptions> = {}) {
  return createVisualEditorHandler({
    brand: {title: 'Acme'},
    secret: SECRET,
    client: fakeClient(),
    links: {store: memoryStore()},
    ...overrides,
  })
}

function request(path: string, init: RequestInit & {cookies?: Record<string, string>} = {}) {
  const headers = new Headers(init.headers)
  headers.set('origin', ORIGIN)
  if (init.cookies) {
    headers.set(
      'cookie',
      Object.entries(init.cookies)
        .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
        .join('; '),
    )
  }
  return new Request(`${ORIGIN}${path}`, {...init, headers})
}

/** `Set-Cookie` values by cookie name. */
function setCookies(response: Response): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';')
    const index = pair!.indexOf('=')
    out[pair!.slice(0, index)] = line
  }
  return out
}

function cookieValue(line: string | undefined) {
  return decodeURIComponent(line!.split(';')[0]!.split('=').slice(1).join('='))
}

const editor = async () => ({
  __sanity_preview: await signPreviewSession(SECRET, Date.now() + 60_000),
})

beforeEach(() => {
  validation.result = {isValid: false}
})

describe('preview mode', () => {
  test('enable: refuses an invalid secret', async () => {
    const response = await handler().handle(
      request('/api/preview-mode/enable?sanity-preview-secret=x'),
    )
    expect(response!.status).toBe(401)
    expect(response!.headers.getSetCookie()).toEqual([])
  })

  test('enable: sets a signed session and the Studio perspective, then redirects', async () => {
    validation.result = {
      isValid: true,
      redirectTo: '/products/hat',
      studioPreviewPerspective: 'rA,drafts',
    }
    const response = await handler().handle(request('/api/preview-mode/enable?x=1'))
    expect(response!.status).toBe(307)
    expect(response!.headers.get('location')).toBe('/products/hat')
    const cookies = setCookies(response!)
    expect(cookies.__sanity_preview).toMatch(/HttpOnly; Secure; SameSite=None/)
    expect(await verifyPreviewSession(SECRET, cookieValue(cookies.__sanity_preview))).not.toBe(null)
    expect(cookies.__sanity_preview_link).toMatch(/Max-Age=0/)
    expect(cookieValue(cookies['sanity-preview-perspective'])).toBe('rA,drafts')
  })

  test('enable: never redirects off-site', async () => {
    validation.result = {isValid: true, redirectTo: '//evil.example/x'}
    const response = await handler().handle(request('/api/preview-mode/enable'))
    expect(response!.headers.get('location')).toBe('/')
  })

  test('disable: clears the cookies and redirects to a same-origin path', async () => {
    const response = await handler().handle(request('/api/preview-mode/disable?redirect=/cart'))
    expect(response!.headers.get('location')).toBe('/cart')
    const cookies = setCookies(response!)
    for (const name of [
      '__sanity_preview',
      '__sanity_preview_link',
      'sanity-preview-perspective',
    ]) {
      expect(cookies[name]).toMatch(/Max-Age=0/)
    }
  })
})

describe('preview()', () => {
  test('outside preview: published, on the CDN', async () => {
    const state = await handler().preview(request('/'))
    expect(state).toMatchObject({enabled: false, linkSession: false, perspective: 'published'})
    expect(state.client.config!()).toMatchObject({perspective: 'published', useCdn: true})
    expect(state.props).toEqual({enabled: false, basePath: '/__visual-editor', direct: false})
  })

  test("an editor's session applies the perspective cookie, without stega or CDN", async () => {
    const state = await handler().preview(
      request('/', {cookies: {...(await editor()), 'sanity-preview-perspective': 'rA,drafts'}}),
    )
    expect(state).toMatchObject({enabled: true, linkSession: false, perspective: ['rA', 'drafts']})
    expect(state.client.config!()).toMatchObject({
      perspective: ['rA', 'drafts'],
      stega: false,
      useCdn: false,
    })
  })

  test('a link session turns preview on, marked as such', async () => {
    const value = await signLinkSession(SECRET, Date.now() + 60_000)
    const state = await handler().preview(request('/', {cookies: {__sanity_preview_link: value}}))
    expect(state).toMatchObject({enabled: true, linkSession: true})
  })

  test("a link session can't pass as an editor's session", async () => {
    const value = await signLinkSession(SECRET, Date.now() + 60_000)
    const state = await handler().preview(request('/', {cookies: {__sanity_preview: value}}))
    expect(state.enabled).toBe(false)
  })

  test('forged or expired sessions and `?studio-preview` thumbnails stay published', async () => {
    const h = handler()
    const expired = await signPreviewSession(SECRET, Date.now() - 1_000)
    const forged = await signPreviewSession('other', Date.now() + 60_000)
    for (const value of [expired, forged, 'garbage']) {
      expect((await h.preview(request('/', {cookies: {__sanity_preview: value}}))).enabled).toBe(
        false,
      )
    }
    expect((await h.preview(request('/?studio-preview', {cookies: await editor()}))).enabled).toBe(
      false,
    )
  })

  test('fetch reads through the hub in preview, through the client outside it', async () => {
    const query = vi.fn(async () => Response.json({result: 'from hub'}))
    const hub: PreviewHubFetcher = {fetch: query}
    const h = handler({hub: () => hub})
    const inPreview = await h.preview(request('/', {cookies: await editor()}))
    expect(await inPreview.fetch('*[0]')).toBe('from hub')
    const outside = await h.preview(request('/'))
    expect(await outside.fetch('*[0]')).toMatchObject({query: '*[0]'})
    expect(query).toHaveBeenCalledTimes(1)
  })
})

describe('short links', () => {
  test('opening a live link leaves a link session and the perspective, then redirects', async () => {
    const store = memoryStore()
    const code = generatePreviewLinkCode()
    const link = createPreviewLink({code, pathname: '/products/hat', perspective: 'drafts'})
    await store.put(link.key, link.value, link.ttlSeconds)
    const response = await handler({links: {store}}).handle(request(link.path))
    expect(response!.status).toBe(307)
    expect(response!.headers.get('location')).toBe('/products/hat')
    const cookies = setCookies(response!)
    expect(await verifyLinkSession(SECRET, cookieValue(cookies.__sanity_preview_link))).not.toBe(
      null,
    )
  })

  test('an unknown link renders the expired page', async () => {
    const response = await handler().handle(request('/p/abcdefghij'))
    expect(response!.status).toBe(404)
    expect(response!.headers.get('content-type')).toMatch(/text\/html/)
  })

  test("a link session can't mint links", async () => {
    const value = await signLinkSession(SECRET, Date.now() + 60_000)
    const response = await handler().handle(
      request('/__visual-editor/share', {
        method: 'POST',
        body: JSON.stringify({pathname: '/'}),
        cookies: {__sanity_preview_link: value},
      }),
    )
    expect(response!.status).toBe(403)
  })

  test('`links: true` keeps links with the hub, end to end', async () => {
    const saved = new Map<string, unknown>()
    const hub: PreviewHubFetcher = {
      async fetch(input, init) {
        const req = new Request(input, init)
        const code = new URL(req.url).pathname.replace('/links/', '')
        if (req.method === 'PUT') {
          saved.set(code, ((await req.json()) as {value: unknown}).value)
          return new Response(null, {status: 204})
        }
        return saved.has(code)
          ? Response.json(saved.get(code))
          : new Response('Not found', {status: 404})
      },
    }
    const h = handler({hub: () => hub, links: true})
    const minted = await h.handle(
      request('/__visual-editor/share', {
        method: 'POST',
        body: JSON.stringify({pathname: '/products/hat'}),
        cookies: await editor(),
      }),
    )
    expect(minted!.status).toBe(200)
    expect(saved.size).toBe(1)
    const opened = await h.handle(request(new URL((await minted!.json()).url).pathname))
    expect(opened!.status).toBe(307)
    expect(opened!.headers.get('location')).toBe('/products/hat')
  })

  test('`links: true` without a hub: minting answers 503', async () => {
    const response = await handler({links: true}).handle(
      request('/__visual-editor/share', {
        method: 'POST',
        body: JSON.stringify({pathname: '/'}),
        cookies: await editor(),
      }),
    )
    expect(response!.status).toBe(503)
  })

  test('an editor can mint one', async () => {
    const response = await handler().handle(
      request('/__visual-editor/share', {
        method: 'POST',
        body: JSON.stringify({pathname: '/products/hat'}),
        cookies: await editor(),
      }),
    )
    expect(response!.status).toBe(200)
    expect((await response!.json()).url).toMatch(/^https:\/\/shop\.example\/p\//)
  })
})

describe('hub routes', () => {
  const remote = () =>
    remotePreviewHub({url: 'https://hub.example', secret: 'hub', fetch: vi.fn() as never})

  test('a remote hub: the socket route hands out direct URLs for the perspective', async () => {
    const hub = remote()
    const h = handler({hub: () => hub})
    const response = await h.handle(
      request('/api/preview/socket', {
        cookies: {...(await editor()), 'sanity-preview-perspective': 'rA,drafts'},
      }),
    )
    expect(response!.status).toBe(200)
    const info = await response!.json()
    expect(await verifyHubToken('hub', new URL(info.socket).searchParams.get('token'))).toEqual({
      perspective: 'rA,drafts',
      liveEdit: false,
    })
    expect((await h.preview(request('/'))).props.direct).toBe(true)
  })

  test('a service binding: 426, and the browser upgrades', async () => {
    const h = handler({hub: () => ({fetch: vi.fn()}) as PreviewHubFetcher})
    const response = await h.handle(request('/api/preview/socket', {cookies: await editor()}))
    expect(response!.status).toBe(426)
  })

  test('outside preview: 403', async () => {
    const hub = remote()
    const response = await handler({hub: () => hub}).handle(request('/api/preview/socket'))
    expect(response!.status).toBe(403)
  })

  test('the live-edit socket needs a live-edit session', async () => {
    const hub = remote()
    const response = await handler({hub: () => hub}).handle(
      request('/api/preview/live-edit/socket', {cookies: await editor()}),
    )
    expect(response!.status).toBe(401)
  })

  test('without a hub, its routes fall through to the app', async () => {
    expect(await handler().handle(request('/api/preview/socket'))).toBe(null)
  })
})

test('other requests fall through', async () => {
  expect(await handler().handle(request('/products/hat'))).toBe(null)
})

test('finalize marks preview responses private', async () => {
  const h = handler()
  const page = () => new Response('<html>', {headers: {'cache-control': 'public, max-age=60'}})
  const preview = h.finalize({enabled: true}, page())
  expect(preview.headers.get('cache-control')).toBe('private, no-store')
  expect(h.finalize({enabled: false}, page()).headers.get('cache-control')).toBe(
    'public, max-age=60',
  )
})

describe('react-router', () => {
  test('loadBar throws a 404 Response outside preview', async () => {
    const visualEditor = createReactRouterVisualEditor({
      brand: {title: 'Acme'},
      secret: SECRET,
      client: fakeClient(),
    })
    await expect(visualEditor.loadBar(request('/__visual-editor'))).rejects.toMatchObject({
      status: 404,
    })
    const data = await visualEditor.loadBar(request('/__visual-editor', {cookies: await editor()}))
    expect(data).toMatchObject({brand: {title: 'Acme'}, perspective: 'drafts'})
  })
})
