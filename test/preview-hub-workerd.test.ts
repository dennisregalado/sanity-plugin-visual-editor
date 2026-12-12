/**
 * The preview hub in the real Workers runtime (workerd, through Miniflare) with SQLite-backed
 * Durable Object storage on disk: an instance saves its mirror, workerd stops (as on an eviction
 * or a deploy), and a new one restores the save and catches up with what changed meanwhile.
 *
 * `@cloudflare/vitest-pool-workers` would run tests inside workerd, but its latest release
 * (0.23.0) needs vitest 4 and this repo uses vitest 5, so the hub is bundled with esbuild and
 * driven from Node instead. Sanity is a fake answering the hub's outbound requests.
 */
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

import {build} from 'esbuild'
import {Miniflare} from 'miniflare'
import {afterAll, beforeAll, describe, expect, test} from 'vitest'

import {runGroq, type Doc} from './stubs/hub-harness'

const QUERY = '*[_type == "page"] | order(_id asc){_id, title}'

function page(id: string, title: string, version = 1): Doc {
  return {
    _id: id,
    _type: 'page',
    _rev: `${id}-r${version}`,
    _updatedAt: new Date(Date.UTC(2026, 11, 1, 0, 0, version)).toISOString(),
    title,
  }
}

let script = ''
let dir = ''

beforeAll(async () => {
  const output = await build({
    // What a hub Worker's entry is (see the README): workerd accepts only handlers as exports.
    stdin: {
      contents: "export {PreviewHub, default} from './src/cloudflare/index.ts'",
      resolveDir: '.',
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    conditions: ['worker', 'browser'],
    external: ['cloudflare:workers'],
    write: false,
    logLevel: 'silent',
  })
  script = output.outputFiles[0].text
  dir = mkdtempSync(join(tmpdir(), 'preview-hub-'))
}, 60_000)

afterAll(() => {
  if (dir) rmSync(dir, {recursive: true, force: true})
})

/** A fake Sanity for the hub's outbound requests: queries over `docs`, and open streams. */
function sanity(docs: Doc[]) {
  const counts = {bulk: 0, manifest: 0, ids: 0}
  const outbound = async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    const kind = url.pathname.split('/')[3]
    if (kind === 'listen' || kind === 'live') {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          if (kind === 'listen') {
            controller.enqueue(new TextEncoder().encode('event: welcome\ndata: {}\n\n'))
          }
        },
      })
      return new Response(body, {headers: {'content-type': 'text/event-stream'}})
    }
    const {query, params} = (await request.json()) as {
      query: string
      params: Record<string, unknown>
    }
    if (url.searchParams.get('perspective') === 'raw') {
      if (query.startsWith('*[!(')) counts[query.endsWith('{_id, _rev}') ? 'manifest' : 'bulk']++
      else if (query === '*[_id in $ids]') counts.ids++
    }
    return Response.json({result: await runGroq(docs, query, params), syncTags: ['s1']})
  }
  return {counts, outbound}
}

async function start(outbound: (request: Request) => Promise<Response>) {
  const mf = new Miniflare({
    modules: true,
    script,
    compatibilityDate: '2026-07-01',
    durableObjects: {PREVIEW_HUB: {className: 'PreviewHub', useSQLite: true}},
    durableObjectsPersist: dir,
    bindings: {
      CF_VERSION_METADATA: {id: 'v1'},
      SANITY_PROJECT_ID: 'p',
      SANITY_DATASET: 'ds',
      SANITY_API_VERSION: '2025-02-19',
      SANITY_API_READ_TOKEN: 't',
    },
    outboundService: outbound as never,
  })
  const call = async <T = any>(path: string, init?: RequestInit) =>
    (await (await mf.dispatchFetch(`http://hub${path}`, init as never)).json()) as T
  const query = () =>
    call('/query', {method: 'POST', body: JSON.stringify({query: QUERY, params: {}})})
  const until = async (check: (stats: any) => boolean, timeout = 15_000) => {
    const started = Date.now()
    while (Date.now() - started < timeout) {
      const stats = await call('/stats')
      if (check(stats)) return stats
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw new Error(`timed out: ${JSON.stringify(await call('/stats'))}`)
  }
  return {mf, call, query, until}
}

describe('the hub in workerd', () => {
  test('a restarted runtime restores the saved mirror and catches up', async () => {
    const docs = [page('a', 'A'), page('b', 'B'), page('c', 'C')]
    const first = sanity(docs)
    const one = await start(first.outbound)
    expect((await one.query()).result).toEqual([
      {_id: 'a', title: 'A'},
      {_id: 'b', title: 'B'},
      {_id: 'c', title: 'C'},
    ])
    const saved = await one.until((s) => s.persistence.status === 'saved')
    expect(saved.persistence).toMatchObject({backend: 'sqlite', mode: 'on'})
    expect(first.counts.bulk).toBe(1)
    const {cursor} = await one.call('/events')
    await one.mf.dispose()

    // While no instance runs: an update, a delete and a create.
    const second = sanity([page('a', 'A2', 2), page('c', 'C'), page('d', 'D')])
    const two = await start(second.outbound)
    try {
      // The first read is Sanity's, never the saved state's.
      expect((await two.query()).result).toEqual([
        {_id: 'a', title: 'A2'},
        {_id: 'c', title: 'C'},
        {_id: 'd', title: 'D'},
      ])
      const restored = await two.until((s) => s.mirrorState === 'loaded')
      expect(restored.persistence).toMatchObject({
        restored: true,
        status: 'restored',
        lastSync: {source: 'restore', stored: 3, changed: 2, removed: 1, fetched: 2},
      })
      expect(second.counts).toEqual({bulk: 0, manifest: 1, ids: 1})
      // Trusted for local evaluation only because the restored mirror matches Sanity.
      const started = Date.now()
      let local = ''
      while (Date.now() - started < 10_000 && local !== 'ok') {
        local = (await two.call('/bench')).keys[0]?.local
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      expect(local).toBe('ok')
      // A cursor from the stopped runtime cannot be continued.
      expect(await two.call(`/events?after=${encodeURIComponent(cursor)}`)).toMatchObject({
        reset: true,
      })
    } finally {
      await two.mf.dispose()
    }
  }, 60_000)

  test('`/queries` answers several reads in one request, in order, each on its own', async () => {
    const hub = await start(sanity([page('a', 'A'), page('b', 'B')]).outbound)
    try {
      const {results} = await hub.call<{results: unknown[]}>('/queries', {
        method: 'POST',
        body: JSON.stringify({
          queries: [
            {query: '*[_id == $id][0].title', params: {id: 'b'}},
            {query: 'not groq ((', params: {}},
            {query: '*[_id == $id][0].title', params: {id: 'a'}, label: 'home'},
          ],
        }),
      })
      expect(results).toEqual([{result: 'B'}, {error: expect.any(String)}, {result: 'A'}])
      // The same key as `/query`: one held result for both.
      expect(
        (
          await hub.call('/query', {
            method: 'POST',
            body: JSON.stringify({query: '*[_id == $id][0].title', params: {id: 'a'}}),
          })
        ).result,
      ).toBe('A')
      expect((await hub.call('/stats')).entries).toBe(2)
      const tooMany = await hub.mf.dispatchFetch('http://hub/queries', {
        method: 'POST',
        body: JSON.stringify({queries: Array.from({length: 101}, () => ({query: '1'}))}),
      })
      expect(tooMany.status).toBe(400)
    } finally {
      await hub.mf.dispose()
    }
  }, 60_000)
})
