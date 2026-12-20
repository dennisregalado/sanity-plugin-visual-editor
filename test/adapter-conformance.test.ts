/**
 * The same scenarios against every framework adapter: the bar's endpoints are the
 * framework-neutral server's, so an adapter may only differ in how it reads preview state.
 */
import type {RequestEvent} from '@sveltejs/kit'
import {beforeEach, describe, expect, test, vi} from 'vitest'

import {RELEASES_QUERY} from '../src/core/perspective'
import {memoryStore} from '../src/core/preview-links'
import type {PreviewClient} from '../src/server'
import {LINK_SESSION_COOKIE, signEditorSession, signLinkSession} from '../src/server/link-session'
import {createReactRouterVisualEditor} from '../src/react-router'
import {createSvelteKitVisualEditor} from '../src/sveltekit'
import {createVisualEditorHandler} from '../src/server/visual-editor-handler'

const next = vi.hoisted(() => ({draft: true, cookies: new Map<string, string>()}))

vi.mock('next/headers', () => ({
  draftMode: async () => ({isEnabled: next.draft, enable: () => {}, disable: () => {}}),
  cookies: async () => ({
    get: (name: string) =>
      next.cookies.has(name) ? {name, value: next.cookies.get(name)} : undefined,
    set: () => {},
    delete: () => {},
  }),
  headers: async () => new Headers({host: 'shop.example', 'x-forwarded-proto': 'https'}),
}))
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('notFound')
  },
  redirect: (target: string) => {
    throw new Error(`redirect ${target}`)
  },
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

/** An editor, a guest who opened a shared `/p/<code>` link, or someone outside preview. */
type Session = 'editor' | 'guest' | 'visitor'

const linkExpiry = () => Date.now() + 60 * 60 * 1000
const guestCookie = async () => signLinkSession(SECRET, linkExpiry())
type Driver = (path: string, init: RequestInit, session: Session) => Promise<Response>

const config = {
  brand: {title: 'Acme'},
  links: {store: memoryStore()},
  secret: SECRET,
  localization: {
    defaultLanguage: 'en',
    languages: [
      {id: 'en', title: 'English'},
      {id: 'fr', title: 'Français'},
    ],
  },
}

const sveltekit: Driver = async (path, init, session) => {
  const editor = createSvelteKitVisualEditor(config)
  const link = session === 'guest' ? await guestCookie() : undefined
  const event = {
    url: new URL(path, ORIGIN),
    request: new Request(new URL(path, ORIGIN), init),
    locals: {sanity: {previewEnabled: session === 'editor', client}},
    cookies: {
      get: (name: string) =>
        name === LINK_SESSION_COOKIE && session === 'guest' ? link : undefined,
      set: () => {},
    },
    setHeaders: () => {},
  } as unknown as RequestEvent
  return editor.handle({event, resolve: () => new Response('page', {status: 299})})
}

const nextjs: Driver = async (path, init, session) => {
  const editor = createNextVisualEditor({...config, client})
  next.draft = session !== 'visitor'
  next.cookies.clear()
  if (session === 'editor') {
    next.cookies.set('__sanity_preview_editor', await signEditorSession(SECRET))
  }
  // Next.js keeps the link's expiry (seconds) as a marker beside draft mode.
  if (session === 'guest') {
    next.cookies.set(LINK_SESSION_COOKIE, String(Math.floor(linkExpiry() / 1000)))
  }
  const request = new Request(new URL(path, ORIGIN), init)
  const handler = init.method === 'POST' ? editor.handlers.POST : editor.handlers.GET
  return handler(request, {params: Promise.resolve({action: path.split('/')[2]?.split('?')[0]})})
}

// TanStack Start (and any framework without a preview mode): the neutral handler, called from the
// app's server entry. The editor session cookie is the preview cookie.
const handler: Driver = async (path, init, session) => {
  const editor = createVisualEditorHandler({...config, client})
  const headers = new Headers(init.headers)
  if (session === 'editor') {
    headers.set('cookie', `__sanity_preview_editor=${await signEditorSession(SECRET)}`)
  }
  if (session === 'guest') headers.set('cookie', `${LINK_SESSION_COOKIE}=${await guestCookie()}`)
  const response = await editor.fetch(new Request(new URL(path, ORIGIN), {...init, headers}))
  return response ?? new Response('page', {status: 299})
}

// React Router: the same handler behind its thin adapter, called from the Worker entry.
const reactRouter: Driver = async (path, init, session) => {
  const editor = createReactRouterVisualEditor({...config, client})
  const headers = new Headers(init.headers)
  if (session === 'editor') {
    headers.set('cookie', `__sanity_preview_editor=${await signEditorSession(SECRET)}`)
  }
  if (session === 'guest') headers.set('cookie', `${LINK_SESSION_COOKIE}=${await guestCookie()}`)
  const response = await editor.fetch(new Request(new URL(path, ORIGIN), {...init, headers}))
  return response ?? new Response('page', {status: 299})
}

const post = (body: unknown, origin = ORIGIN): RequestInit => ({
  method: 'POST',
  headers: {origin},
  body: JSON.stringify(body),
})

describe.each([
  ['SvelteKit', sveltekit],
  ['Next.js', nextjs],
  ['TanStack Start (neutral handler)', handler],
  ['React Router', reactRouter],
])('%s adapter', (_name, request) => {
  beforeEach(() => {
    next.draft = true
    next.cookies.clear()
  })

  test('perspective: sets the cookie in preview', async () => {
    const response = await request(
      '/__visual-editor/perspective',
      post({selected: 'published'}),
      'editor',
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({perspective: 'published'})
    expect(response.headers.get('set-cookie')).toContain('sanity-preview-perspective=published')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
  })

  test('perspective: 404 outside preview, 403 from another origin', async () => {
    const outside = await request(
      '/__visual-editor/perspective',
      post({selected: 'drafts'}),
      'visitor',
    )
    expect(outside.status).toBe(404)
    const foreign = await request(
      '/__visual-editor/perspective',
      post({selected: 'drafts'}, 'https://evil.example'),
      'editor',
    )
    expect(foreign.status).toBe(403)
  })

  test('share: an editor mints a link; a visitor gets 404', async () => {
    const minted = await request(
      '/__visual-editor/share',
      post({pathname: '/products/oil'}),
      'editor',
    )
    expect(minted.status).toBe(200)
    expect(((await minted.json()) as {url: string}).url).toMatch(/^https:\/\/shop\.example\/p\/\w+/)
    expect((await request('/__visual-editor/share', post({pathname: '/'}), 'visitor')).status).toBe(
      404,
    )
  })

  test('a link guest can neither switch perspective nor mint links (403)', async () => {
    const switched = await request(
      '/__visual-editor/perspective',
      post({selected: 'published'}),
      'guest',
    )
    expect(switched.status).toBe(403)
    expect(switched.headers.get('set-cookie')).toBeNull()
    const shared = await request('/__visual-editor/share', post({pathname: '/'}), 'guest')
    expect(shared.status).toBe(403)
  })

  test('share: an off-site pathname is refused', async () => {
    const response = await request(
      '/__visual-editor/share',
      post({pathname: '//evil.example'}),
      'editor',
    )
    expect(response.status).toBe(400)
  })

  test('exit: 204 and clears the perspective cookie; 403 from another origin', async () => {
    const response = await request('/__visual-editor/exit', post({}), 'editor')
    expect(response.status).toBe(204)
    expect(response.headers.getSetCookie().join('\n')).toContain('sanity-preview-perspective=;')
    const foreign = await request(
      '/__visual-editor/exit',
      post({}, 'https://evil.example'),
      'editor',
    )
    expect(foreign.status).toBe(403)
  })

  test('language: the localization option reaches the bar; 404 outside preview', async () => {
    const listed = await request('/__visual-editor/language', {}, 'editor')
    expect(listed.status).toBe(200)
    expect(await listed.json()).toEqual({
      languages: [
        {id: 'en', title: 'English', prefix: ''},
        {id: 'fr', title: 'Français', prefix: '/fr'},
      ],
    })
    const switched = await request(
      '/__visual-editor/language?path=/products/oil&language=fr',
      {},
      'editor',
    )
    expect(await switched.json()).toEqual({href: '/fr/products/oil', translated: false})
    expect((await request('/__visual-editor/language', {}, 'visitor')).status).toBe(404)
  })

  test('document and resolve: 404 when not configured', async () => {
    expect((await request('/__visual-editor/document?path=/', {}, 'editor')).status).toBe(404)
    expect((await request('/__visual-editor/resolve?type=page&id=a', {}, 'editor')).status).toBe(
      404,
    )
  })
})
