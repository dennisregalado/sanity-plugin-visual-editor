import {describe, expect, test} from 'vitest'

import {createPreviewHubClient, PreviewHubError} from '../src/server/preview-hub'

type Call = {path: string; body: any}

/** A hub Worker: `/query` and (unless `old`) `/queries`, answering `answer(query, params)`. */
function fakeHub({old = false}: {old?: boolean} = {}) {
  const calls: Call[] = []
  const answer = (query: string, params: Record<string, unknown>) => {
    if (query === 'fail') throw new Error('query failed')
    return `${query}:${JSON.stringify(params)}`
  }
  const service = {
    async fetch(input: string | Request, init?: RequestInit) {
      const path = new URL(String(input)).pathname
      const body = JSON.parse(String(init?.body))
      calls.push({path, body})
      if (path === '/query') {
        try {
          return Response.json({result: answer(body.query, body.params)})
        } catch (error) {
          return new Response(String(error), {status: 500})
        }
      }
      if (path === '/queries' && !old) {
        return Response.json({
          results: body.queries.map((read: {query: string; params: Record<string, unknown>}) => {
            try {
              return {result: answer(read.query, read.params)}
            } catch (error) {
              return {error: String(error)}
            }
          }),
        })
      }
      return new Response('Not found', {status: 404})
    },
  }
  const hub = createPreviewHubClient(() => service).hubFor('drafts')!
  return {hub, calls}
}

describe('hub reads made together', () => {
  test('go to the hub in one request, each answered in order', async () => {
    const {hub, calls} = fakeHub()
    const results = await Promise.all([
      hub.query('a'),
      hub.query('b', {slug: 'x'}),
      hub.query('c', {}, 'label'),
    ])
    expect(results).toEqual(['a:{}', 'b:{"slug":"x"}', 'c:{}'])
    expect(calls).toHaveLength(1)
    expect(calls[0]).toEqual({
      path: '/queries',
      body: {
        queries: [
          {query: 'a', params: {}},
          {query: 'b', params: {slug: 'x'}},
          {query: 'c', params: {}, label: 'label'},
        ],
      },
    })
  })

  test('reads started a few microtasks apart still go together', async () => {
    const {hub, calls} = fakeHub()
    const later = async (query: string) => {
      for (let i = 0; i < 5; i++) await Promise.resolve()
      return hub.query(query)
    }
    await Promise.all([hub.query('a'), later('b')])
    expect(calls.map((call) => call.path)).toEqual(['/queries'])
  })

  test('a read on its own goes as `/query`, as before', async () => {
    const {hub, calls} = fakeHub()
    expect(await hub.query('a')).toBe('a:{}')
    expect(await hub.query('b')).toBe('b:{}')
    expect(calls.map((call) => call.path)).toEqual(['/query', '/query'])
  })

  test('one failing read fails alone', async () => {
    const {hub} = fakeHub()
    const [ok, failed] = await Promise.allSettled([hub.query('a'), hub.query('fail')])
    expect(ok).toEqual({status: 'fulfilled', value: 'a:{}'})
    expect(failed.status).toBe('rejected')
    expect((failed as PromiseRejectedResult).reason).toBeInstanceOf(PreviewHubError)
  })

  test('a hub Worker without `/queries` gets one request per read, from then on', async () => {
    const {hub, calls} = fakeHub({old: true})
    expect(await Promise.all([hub.query('a'), hub.query('b')])).toEqual(['a:{}', 'b:{}'])
    expect(calls.map((call) => call.path)).toEqual(['/queries', '/query', '/query'])
    await Promise.all([hub.query('c'), hub.query('d')])
    expect(calls.slice(3).map((call) => call.path)).toEqual(['/query', '/query'])
  })
})
