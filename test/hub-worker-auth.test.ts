import {describe, expect, test, vi} from 'vitest'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {},
  WorkerEntrypoint: class {
    env: unknown
    constructor(_ctx: unknown, env: unknown) {
      this.env = env
    }
  },
}))

const {default: worker, PreviewHubBinding} = await import('../src/cloudflare/index')
const {remotePreviewHub, createPreviewHubClient} = await import('../src/server/preview-hub')
const {createHubToken} = await import('../src/core/hub-auth')

const SECRET = 'hub-secret'

function env(secret?: string) {
  const seen: {name: string; request: Request}[] = []
  return {
    seen,
    env: {
      CF_VERSION_METADATA: {id: 'v1'},
      SANITY_PROJECT_ID: 'p',
      SANITY_DATASET: 'd',
      SANITY_API_VERSION: '2025-01-01',
      SANITY_API_READ_TOKEN: 't',
      PREVIEW_HUB_SECRET: secret,
      PREVIEW_HUB: {
        getByName: (name: string) => ({
          fetch: async (request: Request) => {
            seen.push({name, request})
            return Response.json({ok: true})
          },
        }),
      },
    },
  }
}

describe('hub worker entry point with PREVIEW_HUB_SECRET', () => {
  test('accepts requests signed by remotePreviewHub', async () => {
    const {env: e, seen} = env(SECRET)
    const remote = remotePreviewHub({
      url: 'https://hub.example',
      secret: SECRET,
      fetch: ((input: string, init: RequestInit) =>
        worker.fetch(new Request(input, init), e as never)) as typeof fetch,
    })
    const {hubFor} = createPreviewHubClient(() => remote)
    await hubFor('rABC,drafts')!.overlay({_id: 'drafts.x'}, 1)
    expect(seen).toHaveLength(1)
    expect(seen[0]!.name).toBe('rABC,drafts|v1')
    expect(await seen[0]!.request.json()).toEqual({document: {_id: 'drafts.x'}, seq: 1})
  })

  test('refuses unsigned requests and forged headers', async () => {
    const {env: e, seen} = env(SECRET)
    const unsigned = await worker.fetch(
      new Request('https://hub.example/query', {method: 'POST', body: '{}'}),
      e as never,
    )
    expect(unsigned.status).toBe(401)
    const forged = await worker.fetch(
      new Request('https://hub.example/socket', {
        headers: {'x-live-edit': '1', 'x-preview-hub-auth': '9999999999.abc'},
      }),
      e as never,
    )
    expect(forged.status).toBe(401)
    expect(seen).toHaveLength(0)
  })

  test('a browser token sets the perspective and live-edit flag, whatever the browser sends', async () => {
    const {env: e, seen} = env(SECRET)
    const {token} = await createHubToken(SECRET, {perspective: 'rABC,drafts', liveEdit: false})
    const response = await worker.fetch(
      new Request(`https://hub.example/events?after=a%3A1&token=${encodeURIComponent(token)}`, {
        headers: {'x-preview-perspective': 'drafts', 'x-live-edit': '1'},
      }),
      e as never,
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('access-control-allow-origin')).toBe('*')
    const {name, request} = seen[0]!
    expect(name).toBe('rABC,drafts|v1')
    expect(request.headers.get('x-preview-perspective')).toBe('rABC,drafts')
    expect(request.headers.get('x-live-edit')).toBe(null)
    expect(new URL(request.url).search).toBe('?after=a%3A1')
  })

  test('a browser token opens only the socket and the poll', async () => {
    const {env: e, seen} = env(SECRET)
    const {token} = await createHubToken(SECRET, {perspective: 'drafts', liveEdit: true})
    for (const path of ['/query', '/overlay', '/stats']) {
      const response = await worker.fetch(
        new Request(`https://hub.example${path}?token=${encodeURIComponent(token)}`, {
          method: path === '/stats' ? 'GET' : 'POST',
          body: path === '/stats' ? undefined : '{}',
        }),
        e as never,
      )
      expect(response.status).toBe(401)
    }
    expect(seen).toHaveLength(0)
  })

  test('the binding entry point needs no signature', async () => {
    const {env: e, seen} = env(SECRET)
    const binding = new PreviewHubBinding({}, e as never)
    const response = await binding.fetch(
      new Request('https://preview-hub.internal/stats', {
        headers: {'x-preview-perspective': 'drafts'},
      }),
    )
    expect(response.status).toBe(200)
    expect(seen[0]!.name).toBe('drafts|v1')
  })

  test('without a secret, the default entry point trusts every request (service bindings only)', async () => {
    const {env: e, seen} = env()
    const response = await worker.fetch(
      new Request('https://preview-hub.internal/stats'),
      e as never,
    )
    expect(response.status).toBe(200)
    expect(seen).toHaveLength(1)
  })
})
