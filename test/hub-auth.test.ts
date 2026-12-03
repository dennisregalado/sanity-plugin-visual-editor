import {describe, expect, test, vi} from 'vitest'
import {
  createHubToken,
  HUB_AUTH_HEADER,
  HUB_TOKEN_TTL_S,
  sha256,
  signHubRequest,
  verifyHubRequest,
  verifyHubToken,
  type HubRequestClaims,
} from '../src/core/hub-auth'
import {
  createPreviewHubClient,
  isRemotePreviewHub,
  remotePreviewHub,
} from '../src/server/preview-hub'

const SECRET = 'test-secret'
const NOW = 1_800_000_000_000

async function claims(overrides: Partial<HubRequestClaims> = {}): Promise<HubRequestClaims> {
  return {
    method: 'POST',
    path: '/query',
    perspective: 'drafts',
    liveEdit: false,
    bodyHash: await sha256('{"query":"*"}'),
    ...overrides,
  }
}

describe('signed hub requests', () => {
  test('verify with the same secret and claims', async () => {
    const c = await claims()
    const value = await signHubRequest(SECRET, c, NOW)
    expect(await verifyHubRequest(SECRET, value, c, NOW)).toBe(true)
  })

  test('refuse another secret, a changed claim, or an expired signature', async () => {
    const c = await claims()
    const value = await signHubRequest(SECRET, c, NOW)
    expect(await verifyHubRequest('other', value, c, NOW)).toBe(false)
    expect(await verifyHubRequest(SECRET, value, {...c, perspective: 'rX,drafts'}, NOW)).toBe(false)
    expect(await verifyHubRequest(SECRET, value, {...c, liveEdit: true}, NOW)).toBe(false)
    expect(await verifyHubRequest(SECRET, value, {...c, path: '/stats'}, NOW)).toBe(false)
    expect(
      await verifyHubRequest(SECRET, value, {...c, bodyHash: await sha256('{"query":"x"}')}, NOW),
    ).toBe(false)
    expect(await verifyHubRequest(SECRET, value, c, NOW + 61_000)).toBe(false)
    expect(await verifyHubRequest(SECRET, null, c, NOW)).toBe(false)
    expect(await verifyHubRequest(SECRET, 'garbage', c, NOW)).toBe(false)
  })

  test('refuse a signature that expires too far ahead', async () => {
    const c = await claims()
    const value = await signHubRequest(SECRET, c, NOW + 10 * 60_000)
    expect(await verifyHubRequest(SECRET, value, c, NOW)).toBe(false)
  })
})

describe('browser hub tokens', () => {
  test('carry the perspective and live-edit flag', async () => {
    const {token, expiresAt} = await createHubToken(
      SECRET,
      {perspective: 'rABC,drafts', liveEdit: false},
      NOW,
    )
    expect(expiresAt).toBe(Math.floor(NOW / 1000) * 1000 + HUB_TOKEN_TTL_S * 1000)
    expect(await verifyHubToken(SECRET, token, NOW)).toEqual({
      perspective: 'rABC,drafts',
      liveEdit: false,
    })
    const edit = await createHubToken(SECRET, {perspective: 'drafts', liveEdit: true}, NOW)
    expect(await verifyHubToken(SECRET, edit.token, NOW)).toEqual({
      perspective: 'drafts',
      liveEdit: true,
    })
  })

  test('refuse a forged flag or perspective, another secret, or an expired token', async () => {
    const {token} = await createHubToken(SECRET, {perspective: 'drafts', liveEdit: false}, NOW)
    const [expires, , perspective, signature] = token.split('.')
    expect(
      await verifyHubToken(SECRET, [expires, 'e', perspective, signature].join('.'), NOW),
    ).toBe(null)
    const other = btoa('rX,drafts').replace(/=+$/, '')
    expect(await verifyHubToken(SECRET, [expires, '-', other, signature].join('.'), NOW)).toBe(null)
    expect(await verifyHubToken('other', token, NOW)).toBe(null)
    expect(await verifyHubToken(SECRET, token, NOW + (HUB_TOKEN_TTL_S + 1) * 1000)).toBe(null)
    expect(await verifyHubToken(SECRET, null, NOW)).toBe(null)
    expect(await verifyHubToken(SECRET, 'a.b', NOW)).toBe(null)
  })
})

describe('remotePreviewHub', () => {
  function setup() {
    const calls: Request[] = []
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      calls.push(new Request(input, init))
      return Response.json({result: 42, applied: true})
    })
    const remote = remotePreviewHub({
      url: 'https://hub.example.workers.dev/ignored',
      secret: SECRET,
      fetch: fetchMock as unknown as typeof fetch,
    })
    return {calls, remote, ...createPreviewHubClient(() => remote)}
  }

  test('signs queries so the hub can verify them', async () => {
    const {calls, hubFor} = setup()
    const result = await hubFor('rABC,drafts')!.query('*[_type == $t]', {t: 'page'}, 'label')
    expect(result).toBe(42)
    const request = calls[0]!
    expect(request.url).toBe('https://hub.example.workers.dev/query')
    const body = await request.text()
    expect(JSON.parse(body)).toEqual({query: '*[_type == $t]', params: {t: 'page'}, label: 'label'})
    expect(
      await verifyHubRequest(SECRET, request.headers.get(HUB_AUTH_HEADER), {
        method: 'POST',
        path: '/query',
        perspective: 'rABC,drafts',
        liveEdit: false,
        bodyHash: await sha256(body),
      }),
    ).toBe(true)
  })

  test('signs long polls with their query string', async () => {
    const {calls, hubFor} = setup()
    await hubFor('drafts')!.events('?after=abc%3A1&timeout=8000', new AbortController().signal)
    const request = calls[0]!
    expect(request.url).toBe('https://hub.example.workers.dev/events?after=abc%3A1&timeout=8000')
    expect(
      await verifyHubRequest(SECRET, request.headers.get(HUB_AUTH_HEADER), {
        method: 'GET',
        path: '/events?after=abc%3A1&timeout=8000',
        perspective: 'drafts',
        liveEdit: false,
        bodyHash: await sha256(''),
      }),
    ).toBe(true)
  })

  test('answers WebSocket upgrades with 426 instead of proxying them', async () => {
    const {calls, hubFor} = setup()
    expect((await hubFor('drafts')!.socket('')).status).toBe(426)
    expect((await hubFor('drafts')!.editSocket()).status).toBe(426)
    expect(calls).toHaveLength(0)
  })

  test('mints direct connect URLs for the browser', async () => {
    const {hubFor} = setup()
    const info = (await hubFor('rABC,drafts')!.connect())!
    const socket = new URL(info.socket)
    expect(socket.origin).toBe('wss://hub.example.workers.dev')
    expect(socket.pathname).toBe('/socket')
    expect(await verifyHubToken(SECRET, socket.searchParams.get('token'))).toEqual({
      perspective: 'rABC,drafts',
      liveEdit: false,
    })
    expect(new URL(info.events!).pathname).toBe('/events')

    const edit = (await hubFor('drafts')!.connect({liveEdit: true}))!
    expect(edit.events).toBeUndefined()
    expect(await verifyHubToken(SECRET, new URL(edit.socket).searchParams.get('token'))).toEqual({
      perspective: 'drafts',
      liveEdit: true,
    })
  })

  test('a service binding has no connect URLs, though a Fetcher has a TCP connect()', async () => {
    const tcp = vi.fn()
    const binding = {fetch: async () => new Response(), connect: tcp}
    const {hubFor} = createPreviewHubClient(() => binding)
    expect(await hubFor('drafts')!.connect()).toBe(null)
    expect(tcp).not.toHaveBeenCalled()
    expect(isRemotePreviewHub(binding)).toBe(false)
    expect(isRemotePreviewHub(setup().remote)).toBe(true)
  })
})
