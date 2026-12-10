/**
 * The React Router adapter: `createWebVisualEditor` (preview as signed cookies) in React Router's
 * loader shapes. The shared scenarios are in `adapter-conformance.test.ts`; these cover what only
 * a cookie-based preview session has: the Studio's enable route, short-link sessions, the hub
 * routes' preview check, and the settings the factory passes through.
 */
import {beforeEach, describe, expect, test, vi} from 'vitest'

import pkg from '../package.json'
import {RELEASES_QUERY} from '../src/core/perspective'
import {memoryStore} from '../src/core/preview-links'
import {createReactRouterVisualEditor} from '../src/react-router'
import * as barStub from '../src/react-router/bar-server'
import type {PreviewClient} from '../src/server'
import {
  signEditorSession,
  signLinkSession,
  verifyEditorSession,
  verifyLinkSession,
} from '../src/server/link-session'
import {createLiveEditToken, LIVE_EDIT_COOKIE} from '../src/server/preview-hub'

const studio = vi.hoisted(() => ({valid: true, redirectTo: '/products/oil'}))
vi.mock('@sanity/preview-url-secret', () => ({
  validatePreviewUrl: async () => ({isValid: studio.valid, redirectTo: studio.redirectTo}),
}))

const ORIGIN = 'https://shop.example'
const SECRET = 'a-long-random-secret'

const fetched: {query: string; perspective: unknown}[] = []
function makeClient(perspective: unknown = undefined): PreviewClient {
  const self: PreviewClient = {
    withConfig: (config) => makeClient(config.perspective ?? perspective),
    config: () => ({projectId: 'p1'}),
    fetch: async <R>(query: string) => {
      fetched.push({query, perspective})
      if (query === RELEASES_QUERY) return [] as R
      if (query.endsWith('{_id, _type}')) return {_id: 'drafts.home', _type: 'homepage'} as R
      return 'share-secret' as R
    },
  }
  return self
}
const client = makeClient() as PreviewClient &
  Parameters<typeof import('@sanity/preview-url-secret').validatePreviewUrl>[0]

const hubCalls: string[] = []
const service = {
  fetch: async (input: string | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.url
    hubCalls.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}`)
    if (url.endsWith('/overlay')) return Response.json({applied: true})
    if (url.endsWith('/query')) return Response.json({result: 'from-hub'})
    return Response.json({cursor: 'e:1', events: []})
  },
}

const store = memoryStore()
const editor = createReactRouterVisualEditor({
  brand: {title: 'Acme'},
  client,
  secret: SECRET,
  links: {store},
  hub: () => service,
})

type Init = RequestInit & {cookies?: Record<string, string>}
function request(path: string, {cookies = {}, ...init}: Init = {}) {
  const headers = new Headers(init.headers)
  const cookie = Object.entries(cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ')
  if (cookie) headers.set('cookie', cookie)
  return new Request(new URL(path, ORIGIN), {...init, headers})
}
const editorCookies = async () => ({__sanity_preview_editor: await signEditorSession(SECRET)})
const share = (cookies: Record<string, string>) =>
  editor.handle(
    request('/__visual-editor/share', {
      method: 'POST',
      headers: {origin: ORIGIN},
      body: JSON.stringify({pathname: '/products/oil'}),
      cookies,
    }),
  )
const setCookies = (response: Response) =>
  Object.fromEntries(
    response.headers.getSetCookie().map((line) => {
      const [pair, ...attributes] = line.split('; ')
      const index = pair.indexOf('=')
      return [pair.slice(0, index), {value: decodeURIComponent(pair.slice(index + 1)), attributes}]
    }),
  )

beforeEach(() => {
  studio.valid = true
  fetched.length = 0
  hubCalls.length = 0
})

describe('enable route (the Studio turns preview on)', () => {
  test('checks the Studio secret, then starts a signed editor session', async () => {
    studio.valid = false
    const refused = await editor.handle(request('/preview/enable?sanity-preview-secret=x'))
    expect(refused!.status).toBe(401)
    expect(refused!.headers.getSetCookie()).toEqual([])

    studio.valid = true
    const enabled = (await editor.handle(request('/preview/enable?sanity-preview-secret=x')))!
    expect(enabled.status).toBe(307)
    expect(enabled.headers.get('location')).toBe('/products/oil')
    expect(enabled.headers.get('cache-control')).toBe('private, no-store')
    const cookies = setCookies(enabled)
    expect(cookies.__sanity_preview_editor.attributes).toEqual(
      expect.arrayContaining(['HttpOnly', 'Secure', 'SameSite=None', 'Max-Age=86400']),
    )
    expect(await verifyEditorSession(SECRET, cookies.__sanity_preview_editor.value)).not.toBeNull()
    // A link session the browser held before is dropped: this is an editor now.
    expect(cookies.__sanity_preview_link.attributes).toContain('Max-Age=0')

    const session = {__sanity_preview_editor: cookies.__sanity_preview_editor.value}
    expect(await editor.preview(request('/', {cookies: session}))).toMatchObject({
      enabled: true,
      editor: true,
      linkSession: false,
    })
    expect((await share(session))!.status).toBe(200)
  })

  test('a moved enable route answers there; without a secret preview stays off', async () => {
    const moved = createReactRouterVisualEditor({
      brand: {title: 'Acme'},
      client,
      secret: SECRET,
      enablePath: '/api/preview-mode/enable',
    })
    expect(await moved.handle(request('/preview/enable'))).toBeNull()
    expect((await moved.handle(request('/api/preview-mode/enable')))!.status).toBe(307)

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const unset = createReactRouterVisualEditor({brand: {title: 'Acme'}, client, secret: () => ''})
    expect((await unset.handle(request('/preview/enable')))!.status).toBe(503)
    const unsetLinks = createReactRouterVisualEditor({
      brand: {title: 'Acme'},
      client,
      secret: () => undefined,
      links: {store},
    })
    const link = (await unsetLinks.handle(request('/p/abcdefghjkmn')))!
    expect(link.status).toBe(503)
    expect(await link.text()).toContain('couldn’t be opened')
    expect((await unset.preview(request('/', {cookies: await editorCookies()}))).enabled).toBe(
      false,
    )
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })
})

describe('preview state', () => {
  test('off without a session; a forged or expired cookie does nothing', async () => {
    expect(await editor.preview(request('/'))).toEqual({
      enabled: false,
      perspective: 'drafts',
      editor: false,
      linkSession: false,
    })
    const forged = {__sanity_preview_editor: '9999999999.forged'}
    expect((await editor.preview(request('/', {cookies: forged}))).enabled).toBe(false)
    const expired = {
      __sanity_preview_editor: await signEditorSession(SECRET, Date.now() - 1000),
    }
    expect((await editor.preview(request('/', {cookies: expired}))).enabled).toBe(false)
    const otherKey = {__sanity_preview_editor: await signEditorSession('another-secret')}
    expect((await editor.preview(request('/', {cookies: otherKey}))).enabled).toBe(false)
    // A link session is not an editor session, nor the other way round.
    const swapped = {__sanity_preview_editor: await signLinkSession(SECRET, Date.now() + 60_000)}
    expect((await editor.preview(request('/', {cookies: swapped}))).enabled).toBe(false)
  })

  test('reads the perspective cookie, takes loader arguments, and skips Studio thumbnails', async () => {
    const cookies = {...(await editorCookies()), 'sanity-preview-perspective': 'rABC,drafts'}
    const loaderArgs = {request: request('/products/oil', {cookies}), params: {}, context: {}}
    expect(await editor.preview(loaderArgs)).toMatchObject({
      enabled: true,
      perspective: ['rABC', 'drafts'],
    })
    expect((await editor.preview(request('/?studio-preview', {cookies}))).enabled).toBe(false)
  })
})

describe('short links', () => {
  async function mint() {
    const minted = await share(await editorCookies())
    const {url} = (await minted!.json()) as {url: string}
    return new URL(url).pathname
  }

  test('opening a link sets a signed, expiring link session, never the secret', async () => {
    const opened = (await editor.handle(request(await mint())))!
    expect(opened.status).toBe(307)
    expect(opened.headers.get('location')).toBe('/products/oil')
    const cookies = setCookies(opened)
    expect(cookies.__sanity_preview_editor).toBeUndefined()
    const link = cookies.__sanity_preview_link
    expect(link.value).not.toContain(SECRET)
    expect(await verifyLinkSession(SECRET, link.value)).not.toBeNull()
    const maxAge = Number(link.attributes.find((a) => a.startsWith('Max-Age='))!.slice(8))
    expect(maxAge).toBeGreaterThan(2 * 24 * 3600 - 60)
    expect(maxAge).toBeLessThanOrEqual(2 * 24 * 3600)
    expect(cookies['sanity-preview-perspective'].value).toBe('drafts')
  })

  test('a link session previews, but cannot share or pass as an editor', async () => {
    const opened = (await editor.handle(request(await mint())))!
    const session = {__sanity_preview_link: setCookies(opened).__sanity_preview_link.value}
    expect(await editor.preview(request('/', {cookies: session}))).toMatchObject({
      enabled: true,
      editor: false,
      linkSession: true,
    })
    expect(await editor.loadBar(request('/__visual-editor', {cookies: session}))).toMatchObject({
      brand: {title: 'Acme'},
    })
    const refused = (await share(session))!
    expect(refused.status).toBe(403)
    // An editor who opened a link keeps their own session and can still share.
    expect((await share({...session, ...(await editorCookies())}))!.status).toBe(200)
  })

  test('an unknown code renders the expired page; a broken store the unavailable one', async () => {
    const gone = (await editor.handle(request('/p/abcdefghjkmn')))!
    expect(gone.status).toBe(404)
    expect(gone.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(await gone.text()).toContain('This preview link has expired')

    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const broken = createReactRouterVisualEditor({
      brand: {title: 'Acme'},
      client,
      secret: SECRET,
      links: {
        store: {
          get: async () => {
            throw new Error('down')
          },
          put: async () => {},
        },
      },
      renderLinkError: ({status, expired}) => `custom ${status} ${expired}`,
    })
    const unavailable = (await broken.handle(request('/p/abcdefghjkmn')))!
    expect(unavailable.status).toBe(503)
    expect(await unavailable.text()).toBe('custom 503 false')
    error.mockRestore()
  })

  test('exit clears both sessions and the perspective', async () => {
    const response = (await editor.handle(
      request('/__visual-editor/exit', {method: 'POST', headers: {origin: ORIGIN}}),
    ))!
    expect(response.status).toBe(204)
    const cookies = setCookies(response)
    for (const name of [
      '__sanity_preview_editor',
      '__sanity_preview_link',
      'sanity-preview-perspective',
    ]) {
      expect(cookies[name].attributes).toContain('Max-Age=0')
    }
  })
})

describe('hub routes', () => {
  test('events: a previewing tab polls its hub; a visitor is refused; Published has none', async () => {
    const cookies = await editorCookies()
    const ok = (await editor.handle(request('/api/preview/events', {cookies})))!
    expect(ok.status).toBe(200)
    expect(hubCalls).toEqual(['GET /events'])
    expect((await editor.handle(request('/api/preview/events')))!.status).toBe(403)
    const published = (await editor.handle(
      request('/api/preview/events', {
        cookies: {...cookies, 'sanity-preview-perspective': 'published'},
      }),
    ))!
    expect(published.status).toBe(204)
    const stats = (await editor.handle(
      request('/api/preview/hub/stats', {
        cookies: {...cookies, 'sanity-preview-perspective': 'published'},
      }),
    ))!
    expect(await stats.json()).toMatchObject({hub: null, perspective: 'published'})
  })

  test('live-edit: needs a cookie signed with the secret', async () => {
    const post = (token: string) =>
      editor.handle(
        request('/api/preview/live-edit', {
          method: 'POST',
          cookies: {[LIVE_EDIT_COOKIE]: token},
          body: JSON.stringify({document: {_id: 'drafts.a', _type: 'page'}, seq: 1}),
        }),
      )
    expect((await post(await createLiveEditToken('another-secret')))!.status).toBe(401)
    expect((await post(await createLiveEditToken(SECRET)))!.status).toBe(202)
    expect(hubCalls).toEqual(['POST /overlay'])
  })

  test('other paths go to the framework', async () => {
    expect(await editor.handle(request('/api/preview/nope'))).toBeNull()
    expect(await editor.handle(request('/products/oil'))).toBeNull()
    expect(await editor.handle(request('/__visual-editor'))).toBeNull()
  })

  test('hub(): null outside preview; reads the hub, or Sanity when the hub fails', async () => {
    expect(await editor.hub(request('/'))).toBeNull()
    const cookies = {...(await editorCookies()), 'sanity-preview-perspective': 'rABC,drafts'}
    const hub = (await editor.hub({request: request('/', {cookies})}))!
    expect(await hub.query('*[_id == $id][0]', {id: 'a'})).toBe('from-hub')

    const failing = createReactRouterVisualEditor({
      brand: {title: 'Acme'},
      client,
      secret: SECRET,
      hub: () => ({fetch: async () => new Response('down', {status: 500})}),
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fallback = (await failing.hub(request('/', {cookies})))!
    expect(await fallback.query('*[_id == $id][0]', {id: 'a'})).toBe('share-secret')
    expect(fetched.at(-1)!.perspective).toEqual(['rABC', 'drafts'])
    warn.mockRestore()
  })
})

describe('React Router shapes', () => {
  test('loadBar takes loader arguments and throws a private 404 outside preview', async () => {
    const thrown = await editor.loadBar({request: request('/__visual-editor')}).catch((e) => e)
    expect(thrown).toBeInstanceOf(Response)
    expect((thrown as Response).status).toBe(404)
    expect((thrown as Response).headers.get('cache-control')).toBe('private, no-store')
    const cookies = await editorCookies()
    expect(await editor.loadBar({request: request('/__visual-editor', {cookies})})).toMatchObject({
      brand: {title: 'Acme'},
      links: true,
      projectId: 'p1',
    })
  })

  test('finalize marks preview pages private, and leaves public pages alone', async () => {
    const page = () =>
      new Response('<html>', {headers: {'cache-control': 'public, max-age=60', 'x-page': '1'}})
    const visitor = await editor.finalize(request('/'), page())
    expect(visitor.headers.get('cache-control')).toBe('public, max-age=60')
    const cookies = await editorCookies()
    const previewed = await editor.finalize(request('/', {cookies}), page())
    expect(previewed.headers.get('cache-control')).toBe('private, no-store')
    expect(previewed.headers.get('x-robots-tag')).toBe('noindex')
    expect(previewed.headers.get('x-page')).toBe('1')
    expect(await previewed.text()).toBe('<html>')
  })

  test('passes the bar config through, the Visual Editor tool included', async () => {
    const configured = createReactRouterVisualEditor({
      brand: {title: 'Acme'},
      client,
      secret: SECRET,
      studioPath: '/admin',
      visualEditorTool: 'editor',
      projectId: 'p2',
      basePath: '/__bar',
      pageDocuments: [{route: '/', type: 'homepage'}],
      search: {routes: [{title: 'Home', path: '/'}]},
      routesPath: '/api/live',
    })
    const cookies = await editorCookies()
    expect(await configured.loadBar(request('/__bar', {cookies}))).toMatchObject({
      studioPath: '/admin',
      visualEditorTool: 'editor',
      projectId: 'p2',
      basePath: '/__bar',
      pageDocuments: true,
      search: [{kind: 'route', title: 'Route'}],
      links: false,
    })
    expect(configured.bar.options).toMatchObject({studioPath: '/admin', basePath: '/__bar'})
    expect(configured.routes.basePath).toBe('/api/live')
    // The bar's routes moved with `basePath`, the hub's with `routesPath`.
    const document = await configured.handle(request('/__bar/document?path=/', {cookies}))
    expect(await document!.json()).toEqual({document: {_id: 'home', _type: 'homepage'}})
    expect(
      await configured.handle(request('/__visual-editor/document?path=/', {cookies})),
    ).toBeNull()
    expect((await configured.handle(request('/api/live/events', {cookies})))!.status).toBe(204)
    expect(await configured.handle(request('/api/preview/events', {cookies}))).toBeNull()
  })
})

describe('#react-router-bar', () => {
  test('the bar in the browser; the stub in a Worker or Node server build', () => {
    const conditions = pkg.imports['#react-router-bar']
    expect(conditions).toEqual({
      workerd: './dist/react-router-bar-server.js',
      worker: './dist/react-router-bar-server.js',
      node: './dist/react-router-bar-server.js',
      browser: './dist/bar.js',
      default: './dist/react-router-bar-server.js',
    })
    // Resolution takes the first matching key: the server conditions must come before `browser`,
    // which Cloudflare's Vite plugin also sets for the Worker build.
    const keys = Object.keys(conditions)
    expect(keys.indexOf('browser')).toBeGreaterThan(keys.indexOf('workerd'))
    expect(keys.indexOf('browser')).toBeGreaterThan(keys.indexOf('worker'))
    expect(keys.indexOf('browser')).toBeGreaterThan(keys.indexOf('node'))
  })

  test('the stub has what react-router/client mounts, and refuses to run', () => {
    expect(Object.keys(barStub)).toEqual(['mountPreviewBar'])
    expect(() => barStub.mountPreviewBar(null as never, null as never)).toThrow(/browser only/)
  })
})
