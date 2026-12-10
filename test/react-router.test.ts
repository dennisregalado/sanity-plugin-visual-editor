/**
 * The React Router adapter: `createVisualEditorHandler` in React Router's loader shapes. The
 * handler itself is pinned in `visual-editor-handler.test.ts` and the shared scenarios in
 * `adapter-conformance.test.ts`; these cover what the adapter adds (loader arguments, the bar
 * route's 404) and that its factory passes every setting through.
 */
import {describe, expect, test, vi} from 'vitest'

import {RELEASES_QUERY} from '../src/core/perspective'
import {memoryStore} from '../src/core/preview-links'
import {createReactRouterVisualEditor} from '../src/react-router'
import type {PreviewClient} from '../src/server'
import {signEditorSession, verifyEditorSession} from '../src/server/link-session'

vi.mock('@sanity/preview-url-secret', () => ({
  validatePreviewUrl: async (_client: unknown, url: string) => ({
    isValid: new URL(url).searchParams.get('sanity-preview-secret') === 'good',
    redirectTo: '/products/oil',
  }),
}))

const ORIGIN = 'https://shop.example'
const SECRET = 'a-long-random-secret'

function makeClient(perspective: unknown = undefined): PreviewClient {
  return {
    withConfig: (config) => makeClient(config.perspective ?? perspective),
    config: () => ({projectId: 'p1'}),
    fetch: async <R>(query: string) => {
      if (query === RELEASES_QUERY) return [] as R
      if (query.endsWith('{_id, _type}')) return {_id: 'drafts.home', _type: 'homepage'} as R
      return 'share-secret' as R
    },
  }
}
const client = makeClient() as PreviewClient &
  Parameters<typeof import('@sanity/preview-url-secret').validatePreviewUrl>[0]

const service = {
  fetch: async (input: string | Request) => {
    const url = typeof input === 'string' ? input : input.url
    if (url.endsWith('/query')) return Response.json({result: 'from-hub'})
    return Response.json({cursor: 'e:1', events: []})
  },
}

const editor = createReactRouterVisualEditor({
  brand: {title: 'Acme', icon: 'not-serializable'},
  client,
  secret: SECRET,
  links: {store: memoryStore()},
  hub: () => service,
})

function request(path: string, init: RequestInit & {cookie?: string} = {}) {
  const headers = new Headers(init.headers)
  if (init.cookie) headers.set('cookie', init.cookie)
  return new Request(new URL(path, ORIGIN), {...init, headers})
}
const editorCookie = async () => `__sanity_preview_editor=${await signEditorSession(SECRET)}`
const loaderArgs = (req: Request) => ({request: req, params: {}, context: {}})

describe('loader shapes', () => {
  test('preview() takes loader arguments or a Request', async () => {
    const cookie = `${await editorCookie()}; sanity-preview-perspective=rABC,drafts`
    const fromArgs = await editor.preview(loaderArgs(request('/products/oil', {cookie})))
    expect(fromArgs).toMatchObject({previewEnabled: true, perspective: ['rABC', 'drafts']})
    expect(await fromArgs.hub!.query('*[_id == $id][0]', {id: 'a'})).toBe('from-hub')
    const fromRequest = await editor.preview(request('/'))
    expect(fromRequest).toMatchObject({previewEnabled: false, perspective: 'published', hub: null})
  })

  test('loadBar throws a private 404 outside preview, and plain JSON data in it', async () => {
    const thrown = await editor.loadBar(loaderArgs(request('/__visual-editor'))).catch((e) => e)
    expect(thrown).toBeInstanceOf(Response)
    expect((thrown as Response).status).toBe(404)
    expect((thrown as Response).headers.get('cache-control')).toBe('private, no-store')

    const data = await editor.loadBar(
      loaderArgs(request('/__visual-editor', {cookie: await editorCookie()})),
    )
    expect(data).toMatchObject({brand: {title: 'Acme'}, links: true, projectId: 'p1'})
    // The Studio's own icon never travels in loader data.
    expect(data.brand).not.toHaveProperty('icon')
  })

  test('the Studio turns preview on; the editor shares, a link recipient cannot', async () => {
    const enabled = (await editor.fetch(
      request('/api/preview-mode/enable?sanity-preview-secret=good'),
    ))!
    expect(enabled.status).toBe(307)
    const session = enabled.headers
      .getSetCookie()
      .find((cookie) => cookie.startsWith('__sanity_preview_editor='))!
    const value = decodeURIComponent(session.split(';')[0].split('=')[1])
    expect(await verifyEditorSession(SECRET, value)).not.toBeNull()
    const cookie = `__sanity_preview_editor=${value}`

    const share = (cookies: string) =>
      editor.fetch(
        request('/__visual-editor/share', {
          method: 'POST',
          headers: {origin: ORIGIN},
          body: JSON.stringify({pathname: '/products/oil'}),
          cookie: cookies,
        }),
      )
    const minted = (await share(cookie))!
    expect(minted.status).toBe(200)
    const {url} = (await minted.json()) as {url: string}
    const opened = (await editor.fetch(request(new URL(url).pathname)))!
    expect(opened.status).toBe(307)
    const link = opened.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ')
    const recipient = await editor.preview(loaderArgs(request('/', {cookie: link})))
    expect(recipient.previewEnabled).toBe(true)
    expect((await share(link))!.status).toBe(403)
  })

  test('finalize comes with the handler: preview pages are private', async () => {
    const page = new Response('<html>', {headers: {'cache-control': 'public, max-age=60'}})
    const finalized = await editor.finalize(request('/', {cookie: await editorCookie()}), page)
    expect(finalized.headers.get('cache-control')).toBe('private, no-store')
  })
})

describe('the factory passes every setting through', () => {
  test('bar config, routes, preview-mode path and published client', async () => {
    const published = makeClient('published-client')
    const configured = createReactRouterVisualEditor({
      brand: {title: 'Acme'},
      client,
      publishedClient: () => published,
      secret: SECRET,
      studioPath: '/admin',
      visualEditorTool: 'editor',
      projectId: 'p2',
      basePath: '/__bar',
      pageDocuments: [{route: '/', type: 'homepage'}],
      search: {routes: [{title: 'Home', path: '/'}]},
      routesPath: '/api/live',
      previewModePath: '/api/draft',
    })
    const cookie = await editorCookie()
    expect(await configured.loadBar(request('/__bar', {cookie}))).toMatchObject({
      studioPath: '/admin',
      visualEditorTool: 'editor',
      projectId: 'p2',
      basePath: '/__bar',
      pageDocuments: true,
      search: [{kind: 'route', title: 'Route'}],
      links: false,
    })
    // The bar's routes moved with `basePath`, the hub's with `routesPath`, preview mode's with
    // `previewModePath`.
    const document = await configured.fetch(request('/__bar/document?path=/', {cookie}))
    expect(await document!.json()).toEqual({document: {_id: 'home', _type: 'homepage'}})
    expect(await configured.fetch(request('/__visual-editor/document?path=/', {cookie}))).toBeNull()
    expect((await configured.fetch(request('/api/live/events', {cookie})))!.status).toBe(204)
    expect(await configured.fetch(request('/api/preview/events', {cookie}))).toBeNull()
    const enable = await configured.fetch(request('/api/draft/enable?sanity-preview-secret=good'))
    expect(enable!.status).toBe(307)
    expect(await configured.fetch(request('/api/preview-mode/enable'))).toBeNull()
    expect((await configured.preview(request('/'))).client).toBe(published)
  })
})
