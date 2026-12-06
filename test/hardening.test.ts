import type {RequestEvent} from '@sveltejs/kit'
import {beforeEach, describe, expect, test, vi} from 'vitest'

import {RELEASES_QUERY} from '../src/core/perspective'
import {memoryStore} from '../src/core/preview-links'
import {
  createPreviewRoutes,
  isSameOrigin,
  readCookie,
  serializeCookie,
  withHubFallback,
  type PreviewClient,
  type PreviewHub,
} from '../src/server'
import {
  signEditorSession,
  signLinkSession,
  verifyEditorSession,
  verifyLinkSession,
} from '../src/server/link-session'
import {createLiveEditToken, LIVE_EDIT_COOKIE} from '../src/server/preview-hub'
import {createSvelteKitVisualEditor} from '../src/sveltekit'

const next = vi.hoisted(() => ({
  draft: false,
  cookies: new Map<string, string>(),
  set: [] as {name: string; value: string; options: Record<string, unknown>}[],
  deleted: [] as string[],
  valid: true,
}))

vi.mock('next/headers', () => ({
  draftMode: async () => ({
    isEnabled: next.draft,
    enable: () => {
      next.draft = true
      next.cookies.set('__prerender_bypass', 'build-id')
    },
    disable: () => {},
  }),
  cookies: async () => ({
    get: (name: string) =>
      next.cookies.has(name) ? {name, value: next.cookies.get(name)} : undefined,
    set: (name: string, value: string, options: Record<string, unknown>) => {
      next.set.push({name, value, options})
      next.cookies.set(name, value)
    },
    delete: (name: string) => next.deleted.push(name),
  }),
  headers: async () => new Headers({host: 'shop.example'}),
}))
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('notFound')
  },
  redirect: (target: string) => {
    throw new Error(`redirect ${target}`)
  },
}))
vi.mock('@sanity/preview-url-secret', () => ({
  validatePreviewUrl: async () => ({isValid: next.valid, redirectTo: '/products/oil'}),
}))

const {createNextVisualEditor} = await import('../src/next')

const ORIGIN = 'https://shop.example'
const SECRET = 'a-long-random-secret'

const client = {
  withConfig: () => client,
  config: () => ({}),
  fetch: async (query: string) => (query === RELEASES_QUERY ? [] : 'share-secret'),
} as unknown as PreviewClient &
  Parameters<typeof import('@sanity/preview-url-secret').validatePreviewUrl>[0]

describe('cookies', () => {
  test('readCookie finds one cookie among several and ignores a malformed value', () => {
    const request = new Request(ORIGIN, {headers: {cookie: 'a=1; b=two%20words; c=%E0%A4%A'}})
    expect(readCookie(request, 'b')).toBe('two words')
    expect(readCookie(request, 'c')).toBeUndefined()
    expect(readCookie(request, 'd')).toBeUndefined()
  })

  test('serializeCookie writes every attribute', () => {
    expect(
      serializeCookie('n', 'a b', {
        path: '/x',
        maxAge: 60,
        httpOnly: true,
        secure: true,
        sameSite: 'none',
      }),
    ).toBe('n=a%20b; Path=/x; Max-Age=60; HttpOnly; Secure; SameSite=None')
  })
})

describe('isSameOrigin', () => {
  const request = (url: string, headers: Record<string, string>) =>
    new Request(url, {method: 'POST', headers})

  test('the request URL origin, or the host a proxy forwarded', () => {
    expect(isSameOrigin(request(`${ORIGIN}/x`, {origin: ORIGIN}))).toBe(true)
    // Behind a proxy the request URL is internal; the forwarded host names the site.
    expect(
      isSameOrigin(
        request('http://10.0.0.5:3000/x', {origin: ORIGIN, 'x-forwarded-host': 'shop.example'}),
      ),
    ).toBe(true)
  })

  test('another site, or no Origin at all, is refused', () => {
    expect(isSameOrigin(request(`${ORIGIN}/x`, {origin: 'https://evil.example'}))).toBe(false)
    expect(
      isSameOrigin(
        request('http://10.0.0.5:3000/x', {
          origin: 'https://evil.example',
          'x-forwarded-host': 'shop.example',
        }),
      ),
    ).toBe(false)
    expect(isSameOrigin(request(`${ORIGIN}/x`, {}))).toBe(false)
    expect(isSameOrigin(request(`${ORIGIN}/x`, {origin: 'null'}))).toBe(false)
  })
})

describe('sessions', () => {
  test('an editor session and a link session are not interchangeable', async () => {
    const expires = Date.now() + 60_000
    const editor = await signEditorSession(SECRET, expires)
    const link = await signLinkSession(SECRET, expires)
    expect(await verifyEditorSession(SECRET, editor)).not.toBeNull()
    expect(await verifyEditorSession(SECRET, link)).toBeNull()
    expect(await verifyLinkSession(SECRET, editor)).toBeNull()
    expect(await verifyEditorSession('another-secret', editor)).toBeNull()
  })
})

describe('Next.js editor session', () => {
  beforeEach(() => {
    next.draft = true
    next.cookies.clear()
    next.set = []
    next.deleted = []
    next.valid = true
  })

  const editor = () =>
    createNextVisualEditor({
      brand: {title: 'Acme'},
      links: {store: memoryStore()},
      client,
      secret: SECRET,
    })
  const share = (visualEditor: ReturnType<typeof editor>) =>
    visualEditor.handlers.POST(
      new Request(`${ORIGIN}/__visual-editor/share`, {
        method: 'POST',
        headers: {origin: ORIGIN},
        body: JSON.stringify({pathname: '/'}),
      }),
    )

  test('draft mode alone cannot mint a link: deleting the link marker gains nothing', async () => {
    const visualEditor = editor()
    // A link's recipient: draft mode on, marker deleted by hand.
    expect((await share(visualEditor)).status).toBe(403)
    next.cookies.set('__sanity_preview_editor', 'forged.value')
    expect((await share(visualEditor)).status).toBe(403)
    next.cookies.set('__sanity_preview_editor', await signEditorSession(SECRET))
    expect((await share(visualEditor)).status).toBe(200)
  })

  test('enableDraftMode checks the Studio secret, then marks the session as an editor', async () => {
    const visualEditor = editor()
    next.draft = false
    next.valid = false
    const refused = await visualEditor.enableDraftMode(
      new Request(`${ORIGIN}/api/draft-mode/enable`),
    )
    expect(refused.status).toBe(401)
    expect(next.draft).toBe(false)

    next.valid = true
    await expect(
      visualEditor.enableDraftMode(new Request(`${ORIGIN}/api/draft-mode/enable`)),
    ).rejects.toThrow('redirect /products/oil')
    expect(next.draft).toBe(true)
    const cookie = next.set.find((entry) => entry.name === '__sanity_preview_editor')!
    expect(cookie.options).toMatchObject({httpOnly: true, sameSite: 'none', secure: true})
    expect(await verifyEditorSession(SECRET, cookie.value)).not.toBeNull()
    expect((await share(visualEditor)).status).toBe(200)
  })
})

describe('SvelteKit hub routes', () => {
  const hubCalls: string[] = []
  const service = {
    fetch: async (input: string | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.url
      hubCalls.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}`)
      if (url.endsWith('/overlay')) return Response.json({applied: true})
      return Response.json({cursor: 'e:1', events: []})
    },
  }

  function event(path: string, init: RequestInit & {preview?: boolean; perspective?: string} = {}) {
    const {preview = false, perspective = 'drafts', ...requestInit} = init
    const sanityClient = {...client, config: () => ({perspective})}
    return {
      url: new URL(path, ORIGIN),
      request: new Request(new URL(path, ORIGIN), requestInit),
      locals: {
        sanity: {
          previewEnabled: preview,
          client: {...sanityClient, withConfig: () => sanityClient},
        },
      },
      cookies: {get: () => undefined, set: () => {}},
      setHeaders: () => {},
    } as unknown as RequestEvent
  }

  const editor = createSvelteKitVisualEditor({
    brand: {title: 'Acme'},
    secret: 'preview-secret',
    signingSecret: SECRET,
    client,
    hub: () => service,
  })
  const resolve = () => new Response('page', {status: 299})

  beforeEach(() => {
    hubCalls.length = 0
  })

  test('events: a previewing tab polls its hub; a visitor is refused; Published has none', async () => {
    const ok = await editor.handle({event: event('/api/preview/events', {preview: true}), resolve})
    expect(ok.status).toBe(200)
    expect(hubCalls).toEqual(['GET /events'])
    const visitor = await editor.handle({event: event('/api/preview/events'), resolve})
    expect(visitor.status).toBe(403)
    const published = await editor.handle({
      event: event('/api/preview/events', {preview: true, perspective: 'published'}),
      resolve,
    })
    expect(published.status).toBe(204)
  })

  test('live-edit: needs a cookie signed with the signing secret, not the preview secret', async () => {
    const post = (token: string) =>
      editor.handle({
        event: event('/api/preview/live-edit', {
          method: 'POST',
          headers: {cookie: `${LIVE_EDIT_COOKIE}=${token}`},
          body: JSON.stringify({document: {_id: 'drafts.a', _type: 'page'}, seq: 1}),
        }),
        resolve,
      })
    expect((await post(await createLiveEditToken('preview-secret'))).status).toBe(401)
    const accepted = await post(await createLiveEditToken(SECRET))
    expect(accepted.status).toBe(202)
    expect(hubCalls).toEqual(['POST /overlay'])
  })

  test('other paths go to the framework', async () => {
    expect((await editor.handle({event: event('/api/preview/nope'), resolve})).status).toBe(299)
    expect((await editor.handle({event: event('/products/oil'), resolve})).status).toBe(299)
  })

  test('hub(event) is null outside preview and falls back to the client when the hub fails', async () => {
    expect(editor.hub(event('/'))).toBeNull()
    const failing = createSvelteKitVisualEditor({
      brand: {title: 'Acme'},
      secret: SECRET,
      client,
      hub: () => ({fetch: async () => new Response('down', {status: 500})}),
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const hub = failing.hub(event('/', {preview: true}))!
    expect(await hub.query('*[_id == $id][0]', {id: 'a'})).toBe('share-secret')
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })
})

describe('hub secret', () => {
  test('both the reads and the routes send the hub its shared secret', async () => {
    const seen: (string | null)[] = []
    const service = {
      fetch: async (_input: string | Request, init?: RequestInit) => {
        seen.push(new Headers(init?.headers).get('x-preview-hub-secret'))
        return Response.json({result: 'ok', cursor: 'e:1', events: []})
      },
    }
    const editor = createSvelteKitVisualEditor({
      brand: {title: 'Acme'},
      secret: SECRET,
      client,
      hub: () => service,
      hubSecret: () => 'hub-secret',
    })
    await editor.hubFor('drafts')!.query('*')
    const routes = createPreviewRoutes({
      secret: SECRET,
      hub: () => service,
      hubSecret: 'hub-secret',
      fallbackHub: () => 'drafts',
    })
    await routes.handle(new Request(`${ORIGIN}/api/preview/events`))
    expect(seen).toEqual(['hub-secret', 'hub-secret'])
  })
})

describe('createPreviewRoutes', () => {
  test('moved paths answer; the defaults they replaced do not', async () => {
    const routes = createPreviewRoutes({
      secret: SECRET,
      hub: () => undefined,
      paths: {events: '/live/poll'},
      fallbackHub: () => 'drafts',
    })
    expect(routes.route('/live/poll')).toBe('events')
    expect(routes.route('/api/preview/events')).toBeNull()
    expect(routes.route('/api/preview/socket')).toBe('socket')
    expect((await routes.handle(new Request(`${ORIGIN}/live/poll`)))?.status).toBe(204)
  })

  test('live-edit: the size limit counts bytes, and a declared oversize is refused unread', async () => {
    const routes = createPreviewRoutes({secret: SECRET, hub: () => undefined, maxBytes: 100})
    const cookie = `${LIVE_EDIT_COOKIE}=${await createLiveEditToken(SECRET)}`
    // 60 characters, 180 bytes.
    const body = JSON.stringify({document: {_id: 'drafts.a', title: 'é'.repeat(30)}, seq: 1})
    const multibyte = await routes.handle(
      new Request(`${ORIGIN}/api/preview/live-edit`, {method: 'POST', headers: {cookie}, body}),
    )
    expect(multibyte?.status).toBe(413)
    const declared = await routes.handle(
      new Request(`${ORIGIN}/api/preview/live-edit`, {
        method: 'POST',
        headers: {cookie, 'content-length': '5000'},
        body: '{}',
      }),
    )
    expect(declared?.status).toBe(413)
  })
})

describe('withHubFallback', () => {
  test('passes results through and reads directly only on failure', async () => {
    const read = vi.fn(async () => 'direct')
    const healthy = withHubFallback({query: async () => 'hub'} as unknown as PreviewHub, read)
    expect(await healthy.query('*')).toBe('hub')
    expect(read).not.toHaveBeenCalled()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const broken = withHubFallback(
      {
        query: async () => {
          throw new Error('timeout')
        },
      } as unknown as PreviewHub,
      read,
    )
    expect(await broken.query('*', {a: 1})).toBe('direct')
    expect(await broken.query('*', {a: 1})).toBe('direct')
    expect(read).toHaveBeenLastCalledWith('*', {a: 1})
    // Once a minute at most.
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })
})
