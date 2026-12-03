import type {RequestEvent} from '@sveltejs/kit'
import {afterEach, describe, expect, test, vi} from 'vitest'

import {RELEASES_QUERY} from '../src/core/perspective'
import {memoryStore} from '../src/core/preview-links'
import {verifyHubToken} from '../src/core/hub-auth'
import {
  createPreviewBar,
  remotePreviewHub,
  type PreviewClient,
  type PreviewHubFetcher,
} from '../src/server'
import {createSvelteKitPreviewBar, createSvelteKitVisualEditor} from '../src/sveltekit'

const ORIGIN = 'https://shop.example'
const SECRET = 'master-preview-secret'

type Client = PreviewClient & {settings: Record<string, unknown>}

function fakeClient(settings: Record<string, unknown> = {}): Client {
  return {
    settings,
    withConfig: (next: Record<string, unknown>) => fakeClient({...settings, ...next}),
    fetch: async (query: string) => (query === RELEASES_QUERY ? [] : 'share-secret'),
  } as unknown as Client
}

/** What `handlePreviewMode` and `previewBar.handle` left on `event.locals.sanity`. */
function sanityOf(event: RequestEvent) {
  return (event.locals as {sanity: {previewEnabled: boolean; client: Client}}).sanity
}

type Cookie = {value: string; options?: Record<string, unknown>}

/** A RequestEvent after `handlePreviewMode`: preview is on only with the right secret. */
function fakeEvent(path: string, jar = new Map<string, Cookie>(), init: RequestInit = {}) {
  const set = new Map<string, Cookie>()
  const event = {
    url: new URL(path, ORIGIN),
    request: new Request(new URL(path, ORIGIN), init),
    params: {code: path.split('/p/')[1]},
    locals: {
      sanity: {
        previewEnabled: jar.get('__sanity_preview')?.value === SECRET,
        client: fakeClient(),
      },
    } as Record<string, unknown>,
    cookies: {
      get: (name: string) => jar.get(name)?.value,
      set: (name: string, value: string, options: Record<string, unknown>) => {
        set.set(name, {value, options})
      },
    },
    setHeaders: () => {},
  }
  return {event: event as unknown as RequestEvent & {params: {code?: string}}, set}
}

async function caught(promise: unknown) {
  try {
    await promise
  } catch (err) {
    return err as {status: number; location?: string}
  }
  throw new Error('expected a throw')
}

const resolve = () => new Response('ok')

afterEach(() => {
  vi.useRealTimers()
})

describe('createSvelteKitPreviewBar short links', () => {
  async function setup() {
    const now = Date.parse('2026-11-13T12:00:00Z')
    vi.useFakeTimers({now, toFake: ['Date']})
    const bar = createPreviewBar({brand: {title: 'Acme'}, links: {store: memoryStore()}})
    const kit = createSvelteKitPreviewBar({bar, previewSecret: SECRET})
    // An editor (with the preview secret) mints a link.
    const editor = fakeEvent(
      '/preview-bar/share',
      new Map([['__sanity_preview', {value: SECRET}]]),
      {
        method: 'POST',
        headers: {origin: ORIGIN},
        body: JSON.stringify({pathname: '/products/oil'}),
      },
    )
    await kit.handle({event: editor.event, resolve})
    const shared = await kit.share(editor.event)
    expect(shared.status).toBe(200)
    const code = ((await shared.json()) as {url: string}).url.split('/p/')[1]
    return {now, kit, code}
  }

  test('opening a link sets a signed, expiring cookie, never the preview secret', async () => {
    const {now, kit, code} = await setup()
    vi.setSystemTime(now + 60 * 60 * 1000)
    const visitor = fakeEvent(`/p/${code}`)
    await kit.handle({event: visitor.event, resolve})
    const thrown = await caught(kit.openLink(visitor.event))
    expect(thrown).toMatchObject({status: 307, location: '/products/oil'})

    expect(visitor.set.has('__sanity_preview')).toBe(false)
    for (const cookie of visitor.set.values()) expect(cookie.value).not.toContain(SECRET)
    const session = visitor.set.get('__sanity_preview_link')!
    expect(session.options).toMatchObject({httpOnly: true, secure: true, maxAge: 47 * 60 * 60})
    expect(session.value).toMatch(/^\d+\.[A-Za-z0-9_-]+$/)
  })

  test('the link cookie turns preview on until the link expires, and cannot share', async () => {
    const {now, kit, code} = await setup()
    const visitor = fakeEvent(`/p/${code}`)
    await kit.handle({event: visitor.event, resolve})
    await caught(kit.openLink(visitor.event))
    const jar = new Map([['__sanity_preview_link', visitor.set.get('__sanity_preview_link')!]])

    const page = fakeEvent('/products/oil', jar)
    await kit.handle({event: page.event, resolve})
    const sanity = sanityOf(page.event)
    expect(sanity.previewEnabled).toBe(true)
    expect(sanity.client.settings).toMatchObject({useCdn: false, stega: false})

    const share = fakeEvent('/preview-bar/share', jar, {
      method: 'POST',
      headers: {origin: ORIGIN},
      body: JSON.stringify({pathname: '/'}),
    })
    await kit.handle({event: share.event, resolve})
    expect((await kit.share(share.event)).status).toBe(403)

    // Past the link's lifetime the cookie is worthless, even if the browser kept it.
    vi.setSystemTime(now + 2 * 24 * 60 * 60 * 1000)
    const later = fakeEvent('/products/oil', jar)
    await kit.handle({event: later.event, resolve})
    expect(sanityOf(later.event).previewEnabled).toBe(false)
  })

  test('a forged link cookie does nothing; an editor who opened a link can still share', async () => {
    const {kit, code} = await setup()
    const forged = fakeEvent(
      '/products/oil',
      new Map([['__sanity_preview_link', {value: `${2 ** 40}.AAAA`}]]),
    )
    await kit.handle({event: forged.event, resolve})
    expect(sanityOf(forged.event).previewEnabled).toBe(false)

    const jar = new Map([['__sanity_preview', {value: SECRET}]])
    const opened = fakeEvent(`/p/${code}`, jar)
    await kit.handle({event: opened.event, resolve})
    await caught(kit.openLink(opened.event))
    jar.set('__sanity_preview_link', opened.set.get('__sanity_preview_link')!)
    const share = fakeEvent('/preview-bar/share', jar, {
      method: 'POST',
      headers: {origin: ORIGIN},
      body: JSON.stringify({pathname: '/'}),
    })
    await kit.handle({event: share.event, resolve})
    expect((await kit.share(share.event)).status).toBe(200)
  })

  test('exit clears the link cookie too; openLink without the hook fails loudly', async () => {
    const {kit, code} = await setup()
    const exit = await kit.exit(
      fakeEvent('/preview-bar/exit', new Map(), {method: 'POST', headers: {origin: ORIGIN}}).event,
    )
    expect(exit.headers.getSetCookie().map((cookie) => cookie.split('=')[0])).toEqual([
      'sanity-preview-perspective',
      '__sanity_preview',
      '__sanity_preview_link',
    ])
    await expect(kit.openLink(fakeEvent(`/p/${code}`).event)).rejects.toThrow(/previewBar\.handle/)
  })
})

describe('createSvelteKitVisualEditor short links', () => {
  test('the handle opens a link without the secret, and the session previews but cannot share', async () => {
    vi.useFakeTimers({now: Date.parse('2026-11-13T12:00:00Z'), toFake: ['Date']})
    const editor = createSvelteKitVisualEditor({
      brand: {title: 'Acme'},
      links: {store: memoryStore()},
      secret: SECRET,
    })
    const shareInit = {method: 'POST', headers: {origin: ORIGIN}}
    const minted = fakeEvent(
      '/__visual-editor/share',
      new Map([['__sanity_preview', {value: SECRET}]]),
      {
        ...shareInit,
        body: JSON.stringify({pathname: '/products/oil'}),
      },
    )
    const shared = await editor.handle({event: minted.event, resolve})
    const code = ((await shared.json()) as {url: string}).url.split('/p/')[1]

    const opened = await editor.handle({event: fakeEvent(`/p/${code}`).event, resolve})
    expect(opened.status).toBe(307)
    expect(opened.headers.get('location')).toBe('/products/oil')
    const cookies = opened.headers.getSetCookie()
    expect(cookies.some((cookie) => cookie.startsWith('__sanity_preview='))).toBe(false)
    for (const cookie of cookies) expect(cookie).not.toContain(SECRET)
    const link = cookies.find((cookie) => cookie.startsWith('__sanity_preview_link='))!
    expect(link).toContain('Max-Age=172800')
    const jar = new Map([
      ['__sanity_preview_link', {value: decodeURIComponent(link.split(/[=;]/)[1])}],
    ])

    const page = fakeEvent('/products/oil', jar)
    await editor.handle({event: page.event, resolve})
    expect(sanityOf(page.event).previewEnabled).toBe(true)

    const reshare = fakeEvent('/__visual-editor/share', jar, {
      ...shareInit,
      body: '{"pathname":"/"}',
    })
    expect((await editor.handle({event: reshare.event, resolve})).status).toBe(403)
  })
})

describe('handle: hub routes (createPreviewRoutes)', () => {
  const editorJar = () => new Map([['__sanity_preview', {value: SECRET}]])
  const resolve = vi.fn(async () => new Response('page'))

  function withHub(hub: () => PreviewHubFetcher | undefined) {
    return createSvelteKitVisualEditor({
      brand: {title: 'Acme'},
      secret: SECRET,
      client: fakeClient() as never,
      hub,
    })
  }

  test('a binding: the tab socket goes to the hub for the request perspective', async () => {
    const seen: Request[] = []
    const binding: PreviewHubFetcher = {
      fetch: async (input, init) => {
        seen.push(new Request(input, init))
        return new Response('upgraded')
      },
    }
    const jar = editorJar()
    jar.set('sanity-preview-perspective', {value: 'rA,drafts'})
    const {event} = fakeEvent('/api/preview/socket?after=x%3A1', jar, {
      headers: {upgrade: 'websocket'},
    })
    const response = await withHub(() => binding).handle({event, resolve})
    expect(await response.text()).toBe('upgraded')
    expect(seen[0]!.url).toBe('https://preview-hub.internal/socket?after=x%3A1')
    expect(seen[0]!.headers.get('x-preview-perspective')).toBe('rA,drafts')
  })

  test('a remote hub: a plain GET gets direct URLs for the request perspective', async () => {
    const remote = remotePreviewHub({
      url: 'https://hub.example',
      secret: 'hub',
      fetch: vi.fn() as never,
    })
    const jar = editorJar()
    jar.set('sanity-preview-perspective', {value: 'rA,drafts'})
    const {event} = fakeEvent('/api/preview/socket', jar)
    const response = await withHub(() => remote).handle({event, resolve})
    const info = await response.json()
    expect(await verifyHubToken('hub', new URL(info.socket).searchParams.get('token'))).toEqual({
      perspective: 'rA,drafts',
      liveEdit: false,
    })
  })

  test('outside preview: 403; live edits without a session: 401; other paths resolve', async () => {
    const binding: PreviewHubFetcher = {fetch: vi.fn()}
    const editor = withHub(() => binding)
    const socket = fakeEvent('/api/preview/socket', new Map(), {headers: {upgrade: 'websocket'}})
    expect((await editor.handle({event: socket.event, resolve})).status).toBe(403)
    const edit = fakeEvent('/api/preview/live-edit', editorJar(), {
      method: 'POST',
      body: JSON.stringify({document: {_id: 'drafts.a'}, seq: 1}),
    })
    expect((await editor.handle({event: edit.event, resolve})).status).toBe(401)
    const page = fakeEvent('/products/hat')
    expect(await (await editor.handle({event: page.event, resolve})).text()).toBe('page')
    expect(binding.fetch).not.toHaveBeenCalled()
  })
})

describe('createSvelteKitVisualEditor bar config', () => {
  test('passes the bar config through, the Visual Editor tool included', async () => {
    const editor = createSvelteKitVisualEditor({
      brand: {title: 'Acme'},
      secret: SECRET,
      studioPath: '/admin',
      visualEditorTool: 'editor',
    })
    const {event} = fakeEvent('/__visual-editor', new Map([['__sanity_preview', {value: SECRET}]]))
    await editor.handle({event, resolve})
    expect(await editor.loadBar(event)).toMatchObject({
      studioPath: '/admin',
      visualEditorTool: 'editor',
    })
  })
})

describe('createSvelteKitVisualEditor props (for <VisualEditor />)', () => {
  const base = {brand: {title: 'Acme'}, secret: SECRET, client: fakeClient() as never}
  const preview = () => fakeEvent('/', new Map([['__sanity_preview', {value: SECRET}]])).event

  test('a binding: preview on, the bar route, no direct flag', () => {
    // A Cloudflare `Fetcher` has a `connect()` of its own (TCP); it isn't a remote hub.
    const binding = {fetch: vi.fn(), connect: vi.fn()}
    const editor = createSvelteKitVisualEditor({...base, hub: () => binding})
    expect(editor.props(preview())).toEqual({enabled: true, basePath: '/__visual-editor'})
    expect(editor.props(fakeEvent('/').event).enabled).toBe(false)
  })

  test('a remote hub: direct; moved hub routes: their paths', () => {
    const remote = remotePreviewHub({url: 'https://hub.example', secret: 'h', fetch: vi.fn()})
    const editor = createSvelteKitVisualEditor({
      ...base,
      basePath: '/__bar',
      hub: () => remote,
      liveEdit: {basePath: '/hub/'},
    })
    expect(editor.props(preview())).toEqual({
      enabled: true,
      basePath: '/__bar',
      direct: true,
      socketPath: '/hub/socket',
      eventsPath: '/hub/events',
    })
  })

  test('no hub: nothing to follow', () => {
    const editor = createSvelteKitVisualEditor(base)
    expect(editor.props(preview())).toEqual({
      enabled: true,
      basePath: '/__visual-editor',
      live: false,
    })
  })
})
