import {describe, expect, test, vi} from 'vitest'

vi.mock('@sanity/preview-url-secret', () => ({
  validatePreviewUrl: async (_client: unknown, url: string) => ({
    isValid: new URL(url).searchParams.get('sanity-preview-secret') === 'good',
  }),
}))

const {createLiveEditToken, createLiveTicket, LIVE_EDIT_COOKIE, previewHubName, verifyLiveTicket} =
  await import('../src/server/preview-hub')
const {createPreviewRoutes, noHubResponse} = await import('../src/server/preview-routes')

const SECRET = 'test-secret'
const ORIGIN = 'https://shop.example'

/** A fake hub Worker binding that records what reached it. */
function fakeHub() {
  const calls: {url: string; perspective: string | null; upgrade: string | null; body?: string}[] =
    []
  const service = {
    async fetch(input: string | Request, init?: RequestInit) {
      const headers = new Headers(init?.headers)
      calls.push({
        url: String(input),
        perspective: headers.get('x-preview-perspective'),
        upgrade: headers.get('upgrade'),
        body: typeof init?.body === 'string' ? init.body : undefined,
      })
      const {pathname} = new URL(String(input))
      if (pathname === '/overlay') return Response.json({applied: true})
      if (pathname === '/events') return Response.json({cursor: '7', events: []})
      if (pathname === '/stats') return Response.json({entries: 3})
      // A stand-in for a `101`: Node's Response can't carry one.
      return new Response('socket', {status: 200, headers: {'x-socket': pathname}})
    },
  }
  return {service, calls}
}

function routes(hub = fakeHub(), extra: Partial<Parameters<typeof createPreviewRoutes>[0]> = {}) {
  return {
    hub,
    routes: createPreviewRoutes({
      secret: SECRET,
      hub: () => hub.service,
      client: {} as never,
      ...extra,
    }),
  }
}

describe('live tickets', () => {
  test('round-trip the hub name and reject forged or expired ones', async () => {
    const now = Date.UTC(2026, 10, 29, 12, 30)
    const ticket = await createLiveTicket(SECRET, 'rABC,drafts', now)
    expect(await verifyLiveTicket(SECRET, ticket, now)).toBe('rABC,drafts')
    expect(await verifyLiveTicket('other-secret', ticket, now)).toBeNull()
    expect(await verifyLiveTicket(SECRET, ticket.replace('rABC', 'rXYZ'), now)).toBeNull()
    expect(await verifyLiveTicket(SECRET, ticket, now + 14 * 3600_000)).toBeNull()
    expect(await verifyLiveTicket(SECRET, 'garbage', now)).toBeNull()
  })

  test('stay the same within an hour, so a page refresh keeps the tab on its socket', async () => {
    const a = await createLiveTicket(SECRET, 'drafts', Date.UTC(2026, 10, 29, 12, 1))
    const b = await createLiveTicket(SECRET, 'drafts', Date.UTC(2026, 10, 29, 12, 59))
    expect(a).toBe(b)
  })

  test('hub names: drafts and release stacks; none for published or raw', () => {
    expect(previewHubName('drafts')).toBe('drafts')
    expect(previewHubName(['rABC', 'drafts'])).toBe('rABC,drafts')
    expect(previewHubName(undefined)).toBe('drafts')
    expect(previewHubName('published')).toBeNull()
    expect(previewHubName('raw')).toBeNull()
  })
})

describe('createPreviewRoutes', () => {
  test('ignores paths outside its base', async () => {
    const {routes: r} = routes()
    expect(await r.handle(new Request(`${ORIGIN}/products/a`))).toBeNull()
    expect(await r.handle(new Request(`${ORIGIN}/api/preview/unknown`))).toBeNull()
  })

  test('events: a valid ticket reaches its hub, with the cursor and without the ticket', async () => {
    const {routes: r, hub} = routes()
    const ticket = await createLiveTicket(SECRET, 'rABC,drafts')
    const response = await r.handle(
      new Request(`${ORIGIN}/api/preview/events?ticket=${encodeURIComponent(ticket)}&after=5`),
    )
    expect(response?.status).toBe(200)
    expect(await response?.json()).toEqual({cursor: '7', events: []})
    expect(hub.calls).toEqual([
      {
        url: 'https://preview-hub.internal/events?after=5',
        perspective: 'rABC,drafts',
        upgrade: null,
        body: undefined,
      },
    ])
  })

  test('events: 403 without a ticket or preview, 204 without a hub binding', async () => {
    const {routes: r} = routes()
    expect((await r.handle(new Request(`${ORIGIN}/api/preview/events`)))?.status).toBe(403)
    const forged = `${ORIGIN}/api/preview/events?ticket=drafts.9999999999.forged`
    expect((await r.handle(new Request(forged)))?.status).toBe(403)

    const none = createPreviewRoutes({secret: SECRET, hub: () => undefined})
    const ticket = await createLiveTicket(SECRET, 'drafts')
    const response = await none.handle(
      new Request(`${ORIGIN}/api/preview/events?ticket=${encodeURIComponent(ticket)}`),
    )
    expect(response?.status).toBe(204)
  })

  test('hub/stats opens with the fallback (e.g. draft mode) when there is no ticket', async () => {
    const {routes: r, hub} = routes(fakeHub(), {fallbackHub: () => 'drafts'})
    const response = await r.handle(new Request(`${ORIGIN}/api/preview/hub/stats`))
    expect(await response?.json()).toEqual({entries: 3})
    expect(hub.calls[0]).toMatchObject({url: 'https://preview-hub.internal/stats'})
  })

  test('socket: upgrades only, and only through `upgrade()` for other routes', async () => {
    const {routes: r, hub} = routes()
    const ticket = encodeURIComponent(await createLiveTicket(SECRET, 'drafts'))
    const url = `${ORIGIN}/api/preview/socket?ticket=${ticket}`
    expect((await r.handle(new Request(url)))?.status).toBe(426)

    const upgrade = {headers: {upgrade: 'websocket'}}
    const response = await r.upgrade(new Request(url, upgrade))
    expect(response?.headers.get('x-socket')).toBe('/socket')
    expect(hub.calls[0]).toMatchObject({perspective: 'drafts', upgrade: 'websocket'})

    expect(await r.upgrade(new Request(url))).toBeNull()
    expect(await r.upgrade(new Request(`${ORIGIN}/products/a`, upgrade))).toBeNull()
    expect(await r.upgrade(new Request(`${ORIGIN}/api/preview/events`, upgrade))).toBeNull()
  })

  test('socket: without a hub, the upgrade is refused with a body-carrying status, never 204', async () => {
    // Cloudflare's Vite plugin hands a refused upgrade's body to a `Response`; a `204` threw and
    // took the dev server down. The tab can't see the status: it falls back to the 204 long poll.
    const none = createPreviewRoutes({secret: SECRET, hub: () => undefined})
    const ticket = encodeURIComponent(await createLiveTicket(SECRET, 'drafts'))
    const upgrade = {headers: {upgrade: 'websocket'}}
    const refused = await none.upgrade(
      new Request(`${ORIGIN}/api/preview/socket?ticket=${ticket}`, upgrade),
    )
    expect(refused?.status).toBe(404)
    expect(noHubResponse('socket', 'published')?.status).toBe(404)
    expect(noHubResponse('events', 'published')?.status).toBe(204)
  })

  test('live edits: a valid preview secret starts a session; its cookie sends edits', async () => {
    const {routes: r, hub} = routes()
    const bad = await r.handle(
      new Request(`${ORIGIN}/api/preview/live-edit/session?sanity-preview-secret=bad`, {
        method: 'POST',
      }),
    )
    expect(bad?.status).toBe(401)

    const session = await r.handle(
      new Request(`${ORIGIN}/api/preview/live-edit/session?sanity-preview-secret=good`, {
        method: 'POST',
      }),
    )
    expect(session?.status).toBe(204)
    const cookie = session?.headers.get('set-cookie') ?? ''
    expect(cookie).toMatch(/^sanity-live-edit=/)
    expect(cookie).toContain('Path=/api/preview/live-edit')
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('Secure')
    expect(cookie).toContain('SameSite=Strict')

    const edit = (headers: Record<string, string>, body: unknown) =>
      r.handle(
        new Request(`${ORIGIN}/api/preview/live-edit`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        }),
      )
    const document = {_id: 'drafts.page-home', _type: 'page', title: 'Hi'}
    expect((await edit({}, {document, seq: 1}))?.status).toBe(401)

    const token = await createLiveEditToken(SECRET)
    const auth = {cookie: `other=1; ${LIVE_EDIT_COOKIE}=${encodeURIComponent(token)}`}
    const response = await edit(auth, {document, seq: 1})
    expect(response?.status).toBe(202)
    expect(await response?.json()).toEqual({applied: true})
    expect(hub.calls.at(-1)).toMatchObject({
      url: 'https://preview-hub.internal/overlay',
      perspective: 'drafts',
    })

    expect((await edit(auth, {document: {_id: 'page-home'}, seq: 1}))?.status).toBe(400)
  })

  test('the live-edit socket needs the cookie', async () => {
    const {routes: r} = routes()
    const url = `${ORIGIN}/api/preview/live-edit/socket`
    const upgrade = {upgrade: 'websocket'}
    expect((await r.upgrade(new Request(url, {headers: upgrade})))?.status).toBe(401)
    const token = encodeURIComponent(await createLiveEditToken(SECRET))
    const response = await r.upgrade(
      new Request(url, {headers: {...upgrade, cookie: `${LIVE_EDIT_COOKIE}=${token}`}}),
    )
    expect(response?.headers.get('x-socket')).toBe('/socket')
  })

  test('a Worker entry without a client leaves live-edit sessions to the framework', async () => {
    const r = createPreviewRoutes({secret: SECRET, hub: () => fakeHub().service})
    const response = await r.handle(
      new Request(`${ORIGIN}/api/preview/live-edit/session?sanity-preview-secret=good`, {
        method: 'POST',
      }),
    )
    expect(response).toBeNull()
  })

  test('without a secret, everything is refused rather than failing', async () => {
    const r = createPreviewRoutes({secret: '', hub: () => fakeHub().service, client: {} as never})
    const forged = new Request(`${ORIGIN}/api/preview/events?ticket=drafts.9999999999.x`)
    expect((await r.handle(forged))?.status).toBe(403)
    const session = new Request(
      `${ORIGIN}/api/preview/live-edit/session?sanity-preview-secret=good`,
      {
        method: 'POST',
      },
    )
    expect((await r.handle(session))?.status).toBe(503)
    const edit = new Request(`${ORIGIN}/api/preview/live-edit`, {
      method: 'POST',
      headers: {cookie: `${LIVE_EDIT_COOKIE}=1.x`},
      body: '{}',
    })
    expect((await r.handle(edit))?.status).toBe(401)
  })
})
