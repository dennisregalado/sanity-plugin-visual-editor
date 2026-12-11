import {afterEach, describe, expect, test, vi} from 'vitest'

import {type PreviewHubEnv} from '../src/cloudflare'
import {Mirror} from '../src/cloudflare/mirror'
import {persistEnabled, serializedBytes, STORE_FORMAT} from '../src/cloudflare/store'
import {
  createHub,
  fakeSanity,
  FakeStorage,
  openSocket,
  poll,
  runGroq,
  sleep,
  stubWebSockets,
  until,
  type Doc,
} from './stubs/hub-harness'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const QUERY = '*[_type == "page"] | order(_id asc){_id, title}'

/** A saved document: every write gives it a new `_rev` and `_updatedAt`. */
function page(id: string, title: string, version = 1): Doc {
  return {
    _id: id,
    _type: 'page',
    _rev: `${id}-r${version}`,
    _updatedAt: new Date(Date.UTC(2026, 11, 1, 0, 0, version)).toISOString(),
    title,
  }
}

function quiet() {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
}

/** A hub that loaded the mirror from Sanity and saved it. */
async function savedHub(docs: Doc[], vars: Partial<PreviewHubEnv> = {}, storage?: FakeStorage) {
  quiet()
  const sanity = fakeSanity(docs)
  const first = createHub(vars, {storage})
  await first.hub.query(QUERY)
  await until(async () => (await first.stats()).persistence.status === 'saved')
  return {sanity, first, storage: first.storage}
}

/** A new instance on the same storage: what an eviction or a deploy leaves behind. */
async function restart(storage: FakeStorage, vars: Partial<PreviewHubEnv> = {}) {
  const next = createHub(vars, {storage})
  await next.hub.query(QUERY)
  await until(async () => (await next.stats()).mirrorState === 'loaded')
  return next
}

describe('restore after a restart', () => {
  test('a new instance revalidates the saved documents and fetches only what changed', async () => {
    const {sanity, storage} = await savedHub([page('a', 'A'), page('b', 'B'), page('c', 'C')])
    expect(storage.docIds().sort()).toEqual(['a', 'b', 'c'])
    expect(storage.data.get('meta')).toMatchObject({format: STORE_FORMAT})

    // While no instance runs: one update, one delete, one create. None reaches /listen.
    sanity.docs = [page('a', 'A2', 2), page('c', 'C'), page('d', 'D')]
    const before = {...sanity.raw}
    const next = await restart(storage)
    const {persistence} = await next.stats()
    expect(persistence).toMatchObject({
      restored: true,
      status: 'restored',
      lastSync: {source: 'restore', stored: 3, changed: 2, removed: 1, fetched: 2},
    })
    expect(persistence.restoreMs).toBeGreaterThanOrEqual(0)
    // One manifest and one fetch by ID; no bulk load.
    expect(sanity.raw.bulk).toBe(before.bulk)
    expect(sanity.raw.manifest).toBe(before.manifest + 1)
    expect(sanity.raw.ids).toBe(before.ids + 1)

    // The query is trusted locally only if the restored mirror reproduces Sanity's result.
    await until(async () => (await next.entry()).local === 'ok')
    expect(await next.hub.query(QUERY)).toEqual([
      {_id: 'a', title: 'A2'},
      {_id: 'c', title: 'C'},
      {_id: 'd', title: 'D'},
    ])
    // A /listen edit is evaluated locally from the restored mirror.
    sanity.sendMutation(page('c', 'C3', 3))
    await until(async () => (await next.hub.query<{title: string}[]>(QUERY))[1].title === 'C3')

    // The save follows: the update and the create written, the delete removed.
    await until(() => (storage.data.get('d:c') as string)?.includes('C3'), 5_000)
    expect(storage.docIds().sort()).toEqual(['a', 'c', 'd'])
    expect(storage.data.get('d:a')).toContain('A2')
  }, 15_000)

  test('a restart after a write, with no change in Sanity, fetches no document', async () => {
    const {sanity, storage} = await savedHub([page('a', 'A'), page('b', 'B')])
    const before = {...sanity.raw}
    const next = await restart(storage)
    expect((await next.stats()).persistence.lastSync).toMatchObject({changed: 0, removed: 0})
    expect(sanity.raw).toEqual({...before, manifest: before.manifest + 1})
  })

  test('a save far behind Sanity is replaced by one bulk load', async () => {
    const docs = Array.from({length: 300}, (_, i) => page(`p${i}`, `P${i}`))
    const {sanity, storage} = await savedHub(docs)
    sanity.docs = docs.map((doc, i) => page(doc._id, `P${i}!`, 2))
    const before = sanity.raw.bulk
    const next = await restart(storage)
    expect((await next.stats()).persistence.lastSync).toMatchObject({source: 'restore-reload'})
    expect(sanity.raw.bulk).toBe(before + 1)
    expect(sanity.raw.ids).toBe(0)
  })

  test('a cursor from before the restart gets a reset, on a socket and a long poll', async () => {
    const {storage, first} = await savedHub([page('a', 'A')])
    const servers = stubWebSockets()
    const {cursor} = await poll(first.hub)
    const next = await restart(storage)
    expect(await poll(next.hub, cursor)).toMatchObject({reset: true, events: []})
    const socket = await openSocket(next.hub, servers, cursor)
    expect(socket.messages()[0]).toMatchObject({reset: true})
  })

  test('the first read after a restart comes from Sanity, not from storage', async () => {
    const {sanity, storage} = await savedHub([page('a', 'A')])
    sanity.docs = [page('a', 'A2', 2)]
    const next = createHub({}, {storage})
    const queries = sanity.queries
    // Answered before the mirror's catch-up, and already current.
    expect(await next.hub.query(QUERY)).toEqual([{_id: 'a', title: 'A2'}])
    expect(sanity.queries).toBe(queries + 1)
  })
})

describe('saved state that cannot be used', () => {
  test('another format is discarded and the mirror loaded from Sanity', async () => {
    const {sanity, storage} = await savedHub([page('a', 'A')])
    storage.data.set('meta', {...(storage.data.get('meta') as object), format: STORE_FORMAT + 1})
    const before = sanity.raw.bulk
    const next = await restart(storage)
    const {persistence} = await next.stats()
    expect(persistence).toMatchObject({restored: false, discarded: 'format'})
    expect(sanity.raw.bulk).toBe(before + 1)
    await until(async () => (await next.stats()).persistence.status === 'saved')
    expect(storage.data.get('meta')).toMatchObject({format: STORE_FORMAT})
  })

  test('a save for another dataset or mirror configuration is discarded', async () => {
    const {storage} = await savedHub([page('a', 'A')])
    const other = await restart(storage, {SANITY_DATASET: 'staging'})
    expect((await other.stats()).persistence).toMatchObject({discarded: 'config', restored: false})

    await until(async () => (await other.stats()).persistence.status === 'saved')
    const types = await restart(storage, {
      SANITY_DATASET: 'staging',
      PREVIEW_HUB_ON_DEMAND_TYPES: '',
    })
    expect((await types.stats()).persistence).toMatchObject({discarded: 'config'})
  })

  test('corrupt values are skipped and refetched like any changed document', async () => {
    const {storage} = await savedHub([
      page('a', 'A'),
      page('b', 'B'),
      page('c', 'C'),
      page('d', 'D'),
    ])
    storage.data.set('d:a', '{not json')
    storage.data.set('d:b', JSON.stringify(page('x', 'X')))
    storage.data.set('d:c', {not: 'a string'})
    const next = await restart(storage)
    const {persistence} = await next.stats()
    expect(persistence).toMatchObject({
      restored: true,
      corrupt: 3,
      lastSync: {stored: 1, changed: 3, fetched: 3},
    })
    // The corrupt values are deleted, and the refetched documents saved in their place.
    await until(() => String(storage.data.get('d:c')).includes('"C"'), 5_000)
    await until(async () => (await next.entry()).local === 'ok')
  })

  test('no meta (a save cut short) reads as no save', async () => {
    const {sanity, storage} = await savedHub([page('a', 'A')])
    storage.data.delete('meta')
    const before = sanity.raw.bulk
    const next = await restart(storage)
    expect((await next.stats()).persistence.restored).toBe(false)
    expect(sanity.raw.bulk).toBe(before + 1)
  })
})

describe('storage failures', () => {
  test('failed writes: the hub runs from memory, requests still succeed', async () => {
    quiet()
    fakeSanity([page('a', 'A')])
    const storage = new FakeStorage()
    storage.failWrites = true
    const {hub, stats, entry} = createHub({}, {storage})
    expect(await hub.query(QUERY)).toEqual([{_id: 'a', title: 'A'}])
    await until(async () => (await stats()).persistence.status === 'failed')
    expect((await stats()).persistence.error).toMatch(/write failed/)
    await until(async () => (await entry()).local === 'ok')
  })

  test('failed reads: the mirror loads from Sanity', async () => {
    const {sanity, storage} = await savedHub([page('a', 'A')])
    storage.failReads = true
    const before = sanity.raw.bulk
    const next = await restart(storage)
    expect(sanity.raw.bulk).toBe(before + 1)
    expect((await next.stats()).persistence).toMatchObject({status: 'failed', restored: false})
    await until(async () => (await next.entry()).local === 'ok')
  })

  test('a failure mid-restore (Sanity) is the same as a failed bulk load', async () => {
    const {sanity, storage} = await savedHub([page('a', 'A')])
    sanity.failRaw = true
    const next = createHub({}, {storage})
    expect(await next.hub.query(QUERY)).toEqual([{_id: 'a', title: 'A'}])
    await until(async () => (await next.entry()).local === 'off')
    sanity.failRaw = false
  })
})

describe('size limits', () => {
  test('over the budget: refetch-only, and the save is deleted', async () => {
    const {storage} = await savedHub([page('a', 'A'.repeat(500))])
    expect(storage.docIds()).toEqual(['a'])
    const next = createHub({PREVIEW_HUB_MIRROR_MAX_BYTES: '100'}, {storage})
    await next.hub.query(QUERY)
    await until(async () => (await next.stats()).refetchOnly === true)
    await until(() => storage.data.size === 0)
    expect(storage.alarm).toBeNull()
    expect((await next.stats()).persistence.discarded).toBe('over-budget')
  })

  test('a first load over the budget saves nothing', async () => {
    quiet()
    fakeSanity([page('a', 'A'.repeat(500))])
    const {hub, stats, storage} = createHub({PREVIEW_HUB_MIRROR_MAX_BYTES: '100'})
    await hub.query(QUERY)
    await until(async () => (await stats()).refetchOnly === true)
    await sleep(50)
    expect(storage.data.size).toBe(0)
  })

  test('a document over the value limit is not saved; a restore fetches it (SQLite)', async () => {
    const big = page('big', 'x'.repeat(2_500_000))
    const {storage, sanity} = await savedHub([page('a', 'A'), big])
    expect(storage.docIds()).toEqual(['a'])
    const next = await restart(storage)
    const {persistence} = await next.stats()
    expect(persistence.lastSync).toMatchObject({stored: 1, changed: 1, fetched: 1})
    expect(sanity.raw.ids).toBe(1)
  })

  test('key-value-backed storage: 128 KiB values, and the same fallback', async () => {
    const storage = new FakeStorage('kv')
    const {first} = await savedHub(
      [
        page('a', 'A'),
        // Latin-1 is one byte a character, so this fits; the euro signs take two each.
        page('latin', 'é'.repeat(100_000)),
        page('euro', '€'.repeat(70_000)),
        page('big', 'x'.repeat(140_000)),
      ],
      {},
      storage,
    )
    const {persistence} = await first.stats()
    expect(persistence).toMatchObject({backend: 'kv', skippedLarge: 2})
    expect(storage.docIds().sort()).toEqual(['a', 'latin'])
    const next = await restart(storage)
    expect((await next.stats()).persistence.lastSync).toMatchObject({stored: 2, fetched: 2})
  })

  test('a document that grows past the limit drops its saved copy', async () => {
    const {sanity, first, storage} = await savedHub([page('a', 'A')])
    sanity.sendMutation(page('a', 'x'.repeat(2_500_000), 2))
    await until(() => !storage.data.has('d:a'), 5_000)
    expect((await first.stats()).persistence.skippedLarge).toBe(1)
  })

  test('serializedBytes bounds the stored size', () => {
    expect(serializedBytes('abc')).toBe(19)
    expect(serializedBytes('é')).toBe(17)
    expect(serializedBytes('€')).toBe(18)
  })
})

describe('writes', () => {
  test('batched per document, unconfirmed, in at most 128 keys per call', async () => {
    const docs = Array.from({length: 300}, (_, i) => page(`p${String(i).padStart(3, '0')}`, 'P'))
    const {sanity, storage, first} = await savedHub(docs)
    // 300 documents and meta, in 3 + 1 put calls; the cleanup alarm.
    expect(storage.rowsWritten).toBe(302)
    await until(async () => (await first.entry()).local === 'ok')
    const written = storage.rowsWritten
    for (let i = 2; i < 12; i++) sanity.sendMutation(page('p000', `P${i}`, i))
    await until(async () => (await first.hub.query<{title: string}[]>(QUERY))[0].title === 'P11')
    await until(() => storage.rowsWritten > written, 5_000)
    await sleep(100)
    // Ten edits of one document within the flush window: one row.
    expect(storage.rowsWritten).toBe(written + 1)
    expect(storage.data.get('d:p000')).toContain('P11')
    expect(storage.confirmed).toBe(0)
    expect((await first.stats()).persistence.rowsWritten).toBe(storage.rowsWritten)
  }, 10_000)

  test('with persistence off, storage is never touched', async () => {
    quiet()
    fakeSanity([page('a', 'A')])
    const {hub, stats, storage, entry} = createHub({PREVIEW_HUB_PERSIST: 'off'})
    await hub.query(QUERY)
    await until(async () => (await entry()).local === 'ok')
    expect(storage.data.size).toBe(0)
    expect(storage.alarm).toBeNull()
    expect((await stats()).persistence).toMatchObject({mode: 'off', status: 'off'})
  })

  test('persistEnabled', () => {
    expect(persistEnabled(undefined)).toBe(true)
    expect(persistEnabled('')).toBe(true)
    expect(persistEnabled('on')).toBe(true)
    expect(persistEnabled('off')).toBe(false)
    expect(persistEnabled(' OFF ')).toBe(false)
    expect(persistEnabled('false')).toBe(false)
    expect(persistEnabled('0')).toBe(false)
  })
})

describe('the confirming revalidation', () => {
  test('a write that reached neither the load nor /listen is found and fixed', async () => {
    const {sanity, storage} = await savedHub([page('a', 'A'), page('b', 'B')])
    const next = await restart(storage)
    await until(async () => (await next.entry()).local === 'ok')
    // Committed just before /listen connected: no mutation event, and the manifest missed it.
    sanity.docs = [page('a', 'A2', 2)]
    await until(async () => (await next.stats()).persistence.lastRevalidation !== null, 6_000)
    const {persistence} = await next.stats()
    expect(persistence.lastRevalidation).toMatchObject({checked: 1, changed: 1, removed: 1})
    // The trusted query was re-evaluated from the fixed mirror.
    await until(async () => (await next.hub.query<unknown[]>(QUERY)).length === 1)
    expect(await next.hub.query(QUERY)).toEqual([{_id: 'a', title: 'A2'}])
    await until(() => !storage.data.has('d:b'), 5_000)
  }, 15_000)

  test('a document /listen changed just before the manifest is left alone', async () => {
    let manifestDocs: Doc[] = [page('a', 'A')]
    const fetches: string[] = []
    const mirror = new Mirror(async (query, params) => {
      fetches.push(query)
      if (query.endsWith('{_id, _rev}')) return runGroq(manifestDocs, query, params)
      return runGroq(manifestDocs, query, params)
    })
    await mirror.ready()
    // /listen is ahead of the query API: the manifest still shows revision 1.
    mirror.apply('a', page('a', 'A2', 2) as never, 'update')
    expect(await mirror.revalidate()).toEqual([])
    expect(await mirror.evaluate('*[_id == "a"][0].title', {}, 'drafts')).toBe('A2')
    // Long after, Sanity has the last word.
    manifestDocs = [page('a', 'A3', 3)]
    expect(await mirror.revalidate(() => Date.now() + 60_000)).toEqual(['a'])
    expect(await mirror.evaluate('*[_id == "a"][0].title', {}, 'drafts')).toBe('A3')
  })
})

describe('mutations during a load', () => {
  function gatedMirror(docs: Doc[]) {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const mirror = new Mirror(async (query, params) => {
      await gate
      return runGroq(docs, query, params)
    })
    return {mirror, release}
  }

  test('are applied after it, newest wins', async () => {
    const {mirror, release} = gatedMirror([page('a', 'A', 2), page('b', 'B', 1)])
    const ready = mirror.ready()
    // Older than the load's copy of `a` (ignored); newer for `b`; a new document; a deletion.
    expect(mirror.apply('a', page('a', 'A-old', 1) as never, 'update')).toBe(false)
    mirror.apply('b', page('b', 'B2', 2) as never, 'update')
    mirror.apply('c', page('c', 'C', 1) as never, 'appear')
    mirror.apply('drafts.x', undefined, 'disappear', '2026-12-01T00:00:09Z')
    release()
    await ready
    expect(mirror.lastSync).toMatchObject({source: 'bulk', buffered: 4})
    expect(await mirror.evaluate('*[] | order(_id asc){_id, title}', {}, 'drafts')).toEqual([
      {_id: 'a', title: 'A'},
      {_id: 'b', title: 'B2'},
      {_id: 'c', title: 'C'},
    ])
  })

  test('a deletion newer than the load removes the document', async () => {
    const {mirror, release} = gatedMirror([page('a', 'A', 1)])
    const ready = mirror.ready()
    mirror.apply('a', undefined, 'disappear', '2026-12-01T00:00:05Z')
    release()
    await ready
    expect(await mirror.evaluate('*[]._id', {}, 'drafts')).toEqual([])
  })

  test('clearing the mirror mid-load discards that load', async () => {
    const {mirror, release} = gatedMirror([page('a', 'A', 1)])
    const ready = mirror.ready()
    mirror.clear()
    release()
    await expect(ready).rejects.toThrow(/cleared/)
    expect(mirror.loaded).toBe(false)
    expect(mirror.state).toBe('idle')
  })
})

describe('cleanup alarm', () => {
  test('a save is given a cleanup alarm; an instance woken only by it deletes the save', async () => {
    const {storage} = await savedHub([page('a', 'A')])
    expect(storage.alarm).toBeGreaterThan(Date.now() + 6 * 24 * 60 * 60_000)
    const woken = createHub({}, {storage})
    await woken.hub.alarm()
    expect(storage.data.size).toBe(0)
    expect(storage.alarm).toBeNull()
  })

  test('a busy instance sets the alarm again instead', async () => {
    const {storage, first} = await savedHub([page('a', 'A')])
    storage.alarm = null
    await first.hub.alarm()
    expect(storage.docIds()).toEqual(['a'])
    expect(storage.alarm).toBeGreaterThan(Date.now())
  })

  test('with persistence off, the alarm deletes what an earlier configuration saved', async () => {
    const {storage} = await savedHub([page('a', 'A')])
    const off = createHub({PREVIEW_HUB_PERSIST: 'off'}, {storage})
    await off.hub.alarm()
    expect(storage.data.size).toBe(0)
  })
})
