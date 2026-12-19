/**
 * The neutral handler for frameworks without a preview mode (TanStack Start): its own signed
 * cookies are preview mode, so these pin who counts as an editor, who as a link's recipient, and
 * that the factory's settings reach the bar and the routes.
 */
import {describe, expect, test, vi} from 'vitest'

vi.mock('@sanity/preview-url-secret', () => ({
  validatePreviewUrl: async (_client: unknown, url: string) => ({
    isValid: new URL(url).searchParams.get('sanity-preview-secret') === 'good',
    redirectTo: '/products/oil',
  }),
}))

const {RELEASES_QUERY} = await import('../src/core/perspective')
const {memoryStore} = await import('../src/core/preview-links')
const {signEditorSession, signLinkSession} = await import('../src/server/link-session')
const {createVisualEditorHandler} = await import('../src/server/visual-editor-handler')

const ORIGIN = 'https://shop.example'
const SECRET = 'a-long-random-secret'

type Config = Record<string, unknown>
function fakeClient(config: Config = {}): any {
  return {
    config: () => ({projectId: 'p1', ...config}),
    withConfig: (next: Config) => fakeClient({...config, ...next}),
    fetch: async (query: string) => (query === RELEASES_QUERY ? [] : 'share-secret'),
  }
}

function setup(extra: Record<string, unknown> = {}) {
  return createVisualEditorHandler({
    brand: {title: 'Acme'},
    client: fakeClient(),
    secret: SECRET,
    links: {store: memoryStore()},
    ...extra,
  })
}

function request(path: string, init: RequestInit & {cookie?: string} = {}) {
  const headers = new Headers(init.headers)
  if (init.cookie) headers.set('cookie', init.cookie)
  return new Request(new URL(path, ORIGIN), {...init, headers})
}

const post = (body: unknown, cookie?: string): RequestInit & {cookie?: string} => ({
  method: 'POST',
  headers: {origin: ORIGIN},
  body: JSON.stringify(body),
  cookie,
})

const editorCookie = async () => `__sanity_preview_editor=${await signEditorSession(SECRET)}`

/** `name=value` pairs a response sets, for the next request's `cookie` header. */
function cookiesFrom(response: Response) {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ')
}

describe('preview mode', () => {
  test('enable: checks the Studio secret, then sets a signed editor session and redirects', async () => {
    const editor = setup()
    const refused = await editor.fetch(
      request('/api/preview-mode/enable?sanity-preview-secret=bad'),
    )
    expect(refused?.status).toBe(401)
    expect(refused?.headers.getSetCookie()).toEqual([])

    const response = await editor.fetch(
      request('/api/preview-mode/enable?sanity-preview-secret=good'),
    )
    expect(response?.status).toBe(307)
    expect(response?.headers.get('location')).toBe('/products/oil')
    const [session, link] = response!.headers.getSetCookie()
    expect(session).toMatch(/^__sanity_preview_editor=\d+\.[\w-]+; Path=\/; Max-Age=86400;/)
    expect(session).toContain('HttpOnly; Secure; SameSite=None')
    expect(link).toMatch(/^__sanity_preview_link=; Max-Age=0/)

    const preview = await editor.preview(request('/', {cookie: cookiesFrom(response!)}))
    expect(preview.previewEnabled).toBe(true)
  })

  test('without a secret, preview never turns on', async () => {
    const editor = setup({secret: () => undefined})
    expect(
      (await editor.fetch(request('/api/preview-mode/enable?sanity-preview-secret=good')))?.status,
    ).toBe(503)
    const preview = await editor.preview(request('/', {cookie: await editorCookie()}))
    expect(preview.previewEnabled).toBe(false)
  })

  test('a forged or foreign cookie is no session', async () => {
    const editor = setup()
    const forged = `__sanity_preview_editor=${await signEditorSession('another-secret')}`
    expect((await editor.preview(request('/', {cookie: forged}))).previewEnabled).toBe(false)
    // A link session's value under the editor cookie's name: a different signature label.
    const swapped = `__sanity_preview_editor=${await signLinkSession(SECRET, Date.now() + 60_000)}`
    expect((await editor.preview(request('/', {cookie: swapped}))).previewEnabled).toBe(false)
    expect(await editor.loadBar(request('/__visual-editor', {cookie: forged}))).toBeNull()
  })

  test('a short link opens preview for its recipient, who cannot share', async () => {
    const editor = setup()
    const minted = await editor.fetch(
      request('/__visual-editor/share', post({pathname: '/products/oil'}, await editorCookie())),
    )
    expect(minted?.status).toBe(200)
    const {url} = (await minted!.json()) as {url: string}

    const opened = await editor.fetch(request(new URL(url).pathname))
    expect(opened?.status).toBe(307)
    expect(opened?.headers.get('location')).toBe('/products/oil')
    const linkCookie = opened!.headers
      .getSetCookie()
      .find((cookie) => cookie.startsWith('__sanity_preview_link='))
    expect(linkCookie).toMatch(/Max-Age=\d+;/)
    expect(linkCookie).not.toContain('__sanity_preview_editor')
    const cookie = cookiesFrom(opened!)

    const preview = await editor.preview(request('/products/oil', {cookie}))
    expect(preview.previewEnabled).toBe(true)
    const reshare = await editor.fetch(
      request('/__visual-editor/share', post({pathname: '/'}, cookie)),
    )
    expect(reshare?.status).toBe(403)
    // It keeps the perspective it was shared in, as on every adapter.
    const perspective = await editor.fetch(
      request('/__visual-editor/perspective', post({selected: 'published'}, cookie)),
    )
    expect(perspective?.status).toBe(403)
  })

  test('an expired or unknown link renders the expired page', async () => {
    const editor = setup()
    const response = await editor.fetch(request('/p/abcdefghijkl'))
    expect(response?.status).toBe(404)
    expect(response?.headers.get('content-type')).toContain('text/html')
    expect(await response?.text()).toContain('Acme')
  })

  test('?studio-preview shows the published page', async () => {
    const editor = setup()
    const preview = await editor.preview(
      request('/?studio-preview', {cookie: await editorCookie()}),
    )
    expect(preview.previewEnabled).toBe(false)
    expect(preview.client.config?.()).toMatchObject({perspective: 'published', useCdn: true})
  })

  test('disable clears every preview cookie and goes home', async () => {
    const response = await setup().fetch(request('/api/preview-mode/disable'))
    expect(response?.status).toBe(307)
    expect(response?.headers.get('location')).toBe('/')
    const cleared = response!.headers.getSetCookie().join('\n')
    for (const name of [
      'sanity-preview-perspective',
      '__sanity_preview_editor',
      '__sanity_preview_link',
    ]) {
      expect(cleared).toContain(`${name}=; Max-Age=0`)
    }
  })

  test('preview(): the perspective cookie, no CDN, no stega', async () => {
    const editor = setup()
    const preview = await editor.preview(
      request('/', {cookie: `${await editorCookie()}; sanity-preview-perspective=rABC%2Cdrafts`}),
    )
    expect(preview.perspective).toEqual(['rABC', 'drafts'])
    expect(preview.client.config?.()).toMatchObject({
      perspective: ['rABC', 'drafts'],
      useCdn: false,
      stega: false,
    })
    expect(preview.hub).toBeNull() // no hub binding
  })

  test('other paths go to the app', async () => {
    expect(await setup().fetch(request('/products/oil'))).toBeNull()
  })
})

describe('settings reach the bar and the routes', () => {
  test('bar data carries the server config', async () => {
    const editor = setup({
      studioPath: '/admin',
      visualEditorTool: 'editor',
      basePath: '/_bar',
      pageDocuments: [{route: '/', type: 'homepage'}],
    })
    const data = await editor.loadBar(request('/_bar', {cookie: await editorCookie()}))
    expect(data).toMatchObject({
      brand: {title: 'Acme'},
      studioPath: '/admin',
      visualEditorTool: 'editor',
      basePath: '/_bar',
      projectId: 'p1',
      links: true,
      sharing: true,
      pageDocuments: true,
    })
    // The endpoints moved with `basePath`.
    const response = await editor.fetch(
      request('/_bar/perspective', post({selected: 'published'}, await editorCookie())),
    )
    expect(response?.status).toBe(200)
    expect(await editor.fetch(request('/__visual-editor/perspective', post({})))).toBeNull()
  })

  test('previewModePath and routesPath move their routes', async () => {
    const editor = setup({previewModePath: '/preview', routesPath: '/hub-api'})
    expect(
      (await editor.fetch(request('/preview/enable?sanity-preview-secret=good')))?.status,
    ).toBe(307)
    expect(await editor.fetch(request('/api/preview-mode/enable'))).toBeNull()
    // Outside preview the tab's routes refuse; inside, Published has no hub.
    expect((await editor.fetch(request('/hub-api/events')))?.status).toBe(403)
    const cookie = `${await editorCookie()}; sanity-preview-perspective=published`
    expect((await editor.fetch(request('/hub-api/events', {cookie})))?.status).toBe(204)
    expect(await editor.fetch(request('/api/preview/events', {cookie}))).toBeNull()
  })

  test('the hub binding and hub secret reach the hub for the request perspective', async () => {
    const calls: {url: string; headers: Headers}[] = []
    const hub = {
      async fetch(input: string | Request, init?: RequestInit) {
        calls.push({url: String(input), headers: new Headers(init?.headers)})
        return Response.json({events: [], cursor: '1'})
      },
    }
    const editor = setup({hub: () => hub, hubSecret: 'hub-secret'})
    const response = await editor.fetch(
      request('/api/preview/events', {
        cookie: `${await editorCookie()}; sanity-preview-perspective=drafts`,
      }),
    )
    expect(response?.status).toBe(200)
    expect(calls).toHaveLength(1)
    expect(calls[0].headers.get('x-preview-perspective')).toBe('drafts')
    expect([...calls[0].headers.values()].join(' ')).toContain('hub-secret')

    const preview = await editor.preview(request('/', {cookie: await editorCookie()}))
    expect(preview.hub).not.toBeNull()
  })
})

describe('finalize, links without a secret, one verification per request', () => {
  test('finalize marks preview pages private, and leaves public pages alone', async () => {
    const editor = setup()
    const page = () =>
      new Response('<html>', {headers: {'cache-control': 'public, max-age=60', 'x-page': '1'}})
    const visitor = await editor.finalize(request('/'), page())
    expect(visitor.headers.get('cache-control')).toBe('public, max-age=60')
    const previewed = await editor.finalize(request('/', {cookie: await editorCookie()}), page())
    expect(previewed.headers.get('cache-control')).toBe('private, no-store')
    expect(previewed.headers.get('x-robots-tag')).toBe('noindex')
    expect(previewed.headers.get('x-page')).toBe('1')
    expect(await previewed.text()).toBe('<html>')
    // A Studio thumbnail shows the public page, so it stays public too.
    const thumbnail = await editor.finalize(
      request('/?studio-preview', {cookie: await editorCookie()}),
      page(),
    )
    expect(thumbnail.headers.get('cache-control')).toBe('public, max-age=60')
  })

  test('without a secret a link renders the unavailable page, and the warning shows once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const editor = setup({secret: () => undefined})
    const link = (await editor.fetch(request('/p/abcdefghjkmn')))!
    expect(link.status).toBe(503)
    expect(await link.text()).toContain('couldn’t be opened')
    await editor.preview(request('/'))
    await editor.preview(request('/'))
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })

  test('a request’s cookies are verified once, however many loaders read them', async () => {
    const editor = setup()
    const verify = vi.spyOn(crypto.subtle, 'verify')
    const req = request('/', {cookie: await editorCookie()})
    await Promise.all([editor.preview(req), editor.preview(req), editor.loadBar(req)])
    expect(verify).toHaveBeenCalledOnce()
    verify.mockRestore()
  })
})
