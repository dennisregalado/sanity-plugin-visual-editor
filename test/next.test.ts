import {beforeEach, describe, expect, test, vi} from 'vitest'

import {RELEASES_QUERY} from '../src/core/perspective'
import {memoryStore} from '../src/core/preview-links'
import {createPreviewBar, type PreviewClient} from '../src/server'

const state = vi.hoisted(() => ({
  draft: true,
  cookies: new Map<string, string>(),
  set: [] as {name: string; value: string; options: unknown}[],
  deleted: [] as string[],
  enabled: 0,
  disabled: 0,
}))

vi.mock('next/headers', () => ({
  draftMode: async () => ({
    isEnabled: state.draft,
    enable: () => {
      state.enabled++
      // Next's mutable cookies: what `enable()` sets, `cookies().get` reads back.
      state.cookies.set('__prerender_bypass', 'build-preview-id')
    },
    disable: () => {
      state.disabled++
    },
  }),
  cookies: async () => ({
    get: (name: string) =>
      state.cookies.has(name) ? {name, value: state.cookies.get(name)} : undefined,
    set: (name: string, value: string, options: unknown) => state.set.push({name, value, options}),
    delete: (name: string) => state.deleted.push(name),
  }),
  headers: async () => new Headers({host: 'shop.example', 'x-forwarded-proto': 'https'}),
}))

class Thrown extends Error {
  constructor(
    readonly kind: string,
    readonly target?: string,
  ) {
    super(kind)
  }
}
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Thrown('notFound')
  },
  redirect: (target: string) => {
    throw new Thrown('redirect', target)
  },
}))

const {createNextPreviewBar, createNextVisualEditor} = await import('../src/next')
const {verifyLiveTicket, remotePreviewHub} = await import('../src/server/preview-hub')
const {verifyHubToken} = await import('../src/core/hub-auth')

const client = {
  withConfig: () => client,
  fetch: async (query: string) => (query === RELEASES_QUERY ? [] : 'share-secret'),
} as unknown as PreviewClient

const params = (values: Record<string, string>) => ({params: Promise.resolve(values)})

async function thrown(promise: Promise<unknown>) {
  try {
    await promise
  } catch (err) {
    return err as Thrown
  }
  throw new Error('expected a throw')
}

describe('createNextPreviewBar', () => {
  beforeEach(() => {
    state.draft = true
    state.cookies.clear()
    state.set = []
    state.deleted = []
    state.enabled = 0
    state.disabled = 0
  })

  test('loadBar reads draft mode and the perspective cookie; 404 outside draft mode', async () => {
    state.cookies.set('sanity-preview-perspective', 'published')
    const next = createNextPreviewBar({bar: createPreviewBar({brand: {title: 'Acme'}}), client})
    expect(await next.loadBar()).toMatchObject({perspective: 'published', brand: {title: 'Acme'}})
    state.draft = false
    expect((await thrown(next.loadBar())).kind).toBe('notFound')
  })

  test('handlers dispatch by action; exit disables draft mode', async () => {
    const next = createNextPreviewBar({bar: createPreviewBar({brand: {title: 'Acme'}}), client})
    const exit = await next.handlers.POST(
      new Request('https://shop.example/__visual-editor/exit', {
        method: 'POST',
        headers: {origin: 'https://shop.example'},
      }),
      params({action: 'exit'}),
    )
    expect(exit.status).toBe(204)
    expect(state.disabled).toBe(1)
    expect(state.deleted).toEqual(['__sanity_preview_link'])
    const unknown = await next.handlers.GET(
      new Request('https://shop.example/__visual-editor/nope'),
      params({action: 'nope'}),
    )
    expect(unknown.status).toBe(404)
  })

  test('a live link redirects to open, which enables draft mode until it expires', async () => {
    const now = Date.parse('2026-11-13T12:00:00Z')
    vi.useFakeTimers({now, toFake: ['Date']})
    const store = memoryStore()
    const bar = createPreviewBar({brand: {title: 'Acme'}, links: {store}})
    const next = createNextPreviewBar({bar, client})
    const minted = await bar.share({
      request: new Request('https://shop.example/__visual-editor/share', {
        method: 'POST',
        headers: {origin: 'https://shop.example'},
        body: JSON.stringify({pathname: '/products/oil'}),
      }),
      previewEnabled: true,
      client,
      perspective: ['rSpring', 'drafts'],
    })
    const code = ((await minted.json()) as {url: string}).url.split('/p/')[1]

    const check = await thrown(next.checkLink(code))
    expect(check).toMatchObject({kind: 'redirect', target: `/__visual-editor/open/${code}`})

    // An hour later, someone outside draft mode opens it.
    vi.setSystemTime(now + 60 * 60 * 1000)
    state.draft = false
    const open = await thrown(
      next.openLink(
        new Request(`https://shop.example/__visual-editor/open/${code}`),
        params({code}),
      ),
    )
    expect(open).toMatchObject({kind: 'redirect', target: '/products/oil'})
    expect(state.enabled).toBe(1)
    const options = {httpOnly: true, path: '/', sameSite: 'none', secure: true}
    const maxAge = 47 * 60 * 60
    expect(state.set).toEqual([
      {name: '__prerender_bypass', value: 'build-preview-id', options: {...options, maxAge}},
      {
        name: '__sanity_preview_link',
        value: String((now + 2 * 24 * 60 * 60 * 1000) / 1000),
        options: {...options, maxAge},
      },
      {name: 'sanity-preview-perspective', value: 'rSpring,drafts', options},
    ])
    vi.useRealTimers()
  })

  test('an editor already in draft mode opens a link without being marked', async () => {
    const store = memoryStore()
    const bar = createPreviewBar({brand: {title: 'Acme'}, links: {store}})
    const next = createNextPreviewBar({bar, client})
    const minted = await bar.share({
      request: new Request('https://shop.example/preview-bar/share', {
        method: 'POST',
        headers: {origin: 'https://shop.example'},
        body: JSON.stringify({pathname: '/'}),
      }),
      previewEnabled: true,
      client,
      perspective: 'drafts',
    })
    const code = ((await minted.json()) as {url: string}).url.split('/p/')[1]
    await thrown(
      next.openLink(new Request(`https://shop.example/preview-bar/open/${code}`), params({code})),
    )
    expect(state.enabled).toBe(0)
    expect(state.set.map((cookie) => cookie.name)).toEqual(['sanity-preview-perspective'])
  })

  test('share is 403 for a session opened from a link, and allowed once the marker expires', async () => {
    const bar = createPreviewBar({brand: {title: 'Acme'}, links: {store: memoryStore()}})
    const next = createNextPreviewBar({bar, client})
    const share = () =>
      next.handlers.POST(
        new Request('https://shop.example/preview-bar/share', {
          method: 'POST',
          headers: {origin: 'https://shop.example'},
          body: JSON.stringify({pathname: '/'}),
        }),
        params({action: 'share'}),
      )
    state.cookies.set('__sanity_preview_link', String(Math.floor(Date.now() / 1000) + 3600))
    expect((await share()).status).toBe(403)
    state.cookies.set('__sanity_preview_link', String(Math.floor(Date.now() / 1000) - 1))
    expect((await share()).status).toBe(200)
    state.cookies.delete('__sanity_preview_link')
    expect((await share()).status).toBe(200)
  })

  test('dead links are notFound; open sends a dead link back to /p/', async () => {
    const next = createNextPreviewBar({
      bar: createPreviewBar({brand: {title: 'Acme'}, links: {store: memoryStore()}}),
      client,
    })
    expect((await thrown(next.checkLink('AAAAAAAAAAAA'))).kind).toBe('notFound')
    const open = await thrown(
      next.openLink(
        new Request('https://shop.example/__visual-editor/open/AAAAAAAAAAAA'),
        params({code: 'AAAAAAAAAAAA'}),
      ),
    )
    expect(open).toMatchObject({kind: 'redirect', target: '/p/AAAAAAAAAAAA'})
    expect(state.enabled).toBe(0)
  })
})

describe('createNextVisualEditor', () => {
  const hubCalls: {url: string; perspective: string | null}[] = []
  const service = {
    async fetch(input: string | Request, init?: RequestInit) {
      hubCalls.push({
        url: String(input),
        perspective: new Headers(init?.headers).get('x-preview-perspective'),
      })
      if (String(input).endsWith('/query')) return Response.json({result: {title: 'Draft'}})
      return Response.json({entries: 1})
    },
  }
  const editor = (hub: boolean) =>
    createNextVisualEditor({
      brand: {title: 'Acme'},
      client: client as never,
      secret: 's3cret',
      ...(hub ? {hub: () => service} : {}),
    })

  beforeEach(() => {
    state.draft = true
    state.cookies.clear()
    hubCalls.length = 0
  })

  test('live() signs a ticket for the request perspective, in draft mode only', async () => {
    state.cookies.set('sanity-preview-perspective', 'rABC,drafts')
    const live = await editor(true).live()
    expect(await verifyLiveTicket('s3cret', live?.ticket)).toBe('rABC,drafts')
    // A new render stamp each time, so the tab can tell when a refreshed page has committed.
    const again = await editor(true).live()
    expect(live?.rendered).toBeTruthy()
    expect(again?.rendered).not.toBe(live?.rendered)
    expect(again?.ticket).toBe(live?.ticket)

    state.cookies.set('sanity-preview-perspective', 'published')
    expect(await editor(true).live()).toBeNull()
    state.cookies.clear()
    state.draft = false
    expect(await editor(true).live()).toBeNull()
    state.draft = true
    expect(await editor(false).live()).toBeNull()
  })

  test('hub() reads through the hub for the request perspective', async () => {
    const hub = await editor(true).hub()
    expect(await hub?.query('*[_id == $id][0]', {id: 'a'})).toEqual({title: 'Draft'})
    expect(hubCalls[0]).toEqual({url: 'https://preview-hub.internal/query', perspective: 'drafts'})
    state.draft = false
    expect(await editor(true).hub()).toBeNull()
  })

  test('routes answer the hub routes (draft mode opens stats) and 404 the rest', async () => {
    const next = editor(true)
    const stats = await next.routes.GET(new Request('https://shop.example/api/preview/hub/stats'))
    expect(await stats.json()).toEqual({entries: 1})
    const other = await next.routes.GET(new Request('https://shop.example/api/preview/nope'))
    expect(other.status).toBe(404)
    state.draft = false
    const closed = await next.routes.GET(new Request('https://shop.example/api/preview/hub/stats'))
    expect(closed.status).toBe(403)
  })

  test('a remote hub (Vercel, Netlify): direct tickets, and the socket route hands out hub URLs', async () => {
    const remote = remotePreviewHub({
      url: 'https://hub.example',
      secret: 'hub',
      fetch: vi.fn() as never,
    })
    const next = createNextVisualEditor({
      brand: {title: 'Acme'},
      client: client as never,
      secret: 's3cret',
      hub: () => remote,
    })
    state.cookies.set('sanity-preview-perspective', 'rABC,drafts')
    const live = await next.live()
    expect(live?.direct).toBe(true)
    const response = await next.routes.GET(
      new Request(
        `https://shop.example/api/preview/socket?ticket=${encodeURIComponent(live!.ticket)}`,
      ),
    )
    expect(response.status).toBe(200)
    const info = await response.json()
    expect(await verifyHubToken('hub', new URL(info.socket).searchParams.get('token'))).toEqual({
      perspective: 'rABC,drafts',
      liveEdit: false,
    })
    // A service binding has no direct URLs.
    expect((await editor(true).live())?.direct).toBeUndefined()
  })

  test('keeps the preview bar surface', async () => {
    const next = editor(false)
    expect(await next.loadBar()).toMatchObject({
      brand: {title: 'Acme'},
      visualEditorTool: 'visual-editor',
    })
    expect(typeof next.handlers.GET).toBe('function')
  })

  test('passes the bar config through, the Visual Editor tool included', async () => {
    const next = createNextVisualEditor({
      brand: {title: 'Acme'},
      client: client as never,
      studioPath: '/admin',
      visualEditorTool: 'editor',
    })
    expect(await next.loadBar()).toMatchObject({studioPath: '/admin', visualEditorTool: 'editor'})
  })
})
