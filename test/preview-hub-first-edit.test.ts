/**
 * The first edit after the hub starts: an unsaved edit to a query the hub has not verified yet
 * shows from the mirror at once, verification runs while the editor types, and a save the mirror
 * has before Sanity's query API never leaves a query distrusted.
 */
import {afterEach, expect, test, vi} from 'vitest'

import {
  createHub,
  fakeSanity,
  poll,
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

const QUERY = '*[_type == "page"]{_id, title}'
/** The hub waits this long after the last read before verifying (`VERIFY_DELAY_MS`). */
const VERIFY_DELAY_MS = 750

function setup() {
  const sanity = fakeSanity([{_id: 'home', _type: 'page', title: 'Home'}])
  return {sanity, ...createHub()}
}

/** An unsaved Studio edit of the home page's draft. */
function overlay(hub: ReturnType<typeof createHub>['hub'], title: string, seq: number) {
  return hub.fetch(
    new Request('https://hub/overlay', {
      method: 'POST',
      body: JSON.stringify({document: {_id: 'drafts.home', _type: 'page', title}, seq}),
    }),
  )
}

const title = async (hub: ReturnType<typeof createHub>['hub']) =>
  (await hub.query<{title: string}[]>(QUERY))[0].title

test('an edit to a query not verified yet shows from the mirror at once', async () => {
  const {hub, entry} = setup()
  await hub.query(QUERY)
  const {cursor} = await poll(hub)
  expect((await entry()).local).toBe('unknown')

  // The editor types before reads have paused long enough for the usual verification.
  const started = performance.now()
  expect(await (await overlay(hub, 'Home typed', 1)).json()).toEqual({applied: true})
  const {events} = await poll(hub, cursor)
  const elapsed = performance.now() - started

  expect(events.at(-1)).toMatchObject({source: 'local'})
  expect(Object.values(events.at(-1)!.results ?? {})).toEqual([
    [{_id: 'home', title: 'Home typed'}],
  ])
  expect(elapsed).toBeLessThan(VERIFY_DELAY_MS)
  expect(await entry()).toMatchObject({local: 'ok', mismatches: 0})
})

test('a query is verified while an editor types, against the saved documents', async () => {
  const {hub, entry} = setup()
  await hub.query(QUERY)
  // Typing goes on: every keystroke is newer than Sanity's result.
  for (let seq = 1; seq <= 5; seq++) {
    await overlay(hub, `Home ${'x'.repeat(seq)}`, seq)
    await sleep(100)
  }
  expect(await entry()).toMatchObject({local: 'ok', mismatches: 0})
  expect(await title(hub)).toBe('Home xxxxx')
})

test('a real difference still distrusts the query, and the edit waits for the save', async () => {
  const {hub, entry, sanity} = setup()
  // Sanity answers something local evaluation does not reproduce (no save involved).
  sanity.respond = () => Response.json({result: [{_id: 'home', title: 'Other'}], syncTags: ['s1']})
  await hub.query(QUERY)
  await overlay(hub, 'Home typed', 1)
  await until(async () => (await entry()).local === 'off')
  expect((await entry()).mismatches).toBe(1)
  expect(await title(hub)).toBe('Other')
})

test('a save the mirror has before Sanity does leaves the query unjudged, then trusted', async () => {
  const {hub, entry, sanity} = setup()
  await hub.query(QUERY)
  // A save reaches /listen; Sanity's query API does not show it yet.
  const saved: Doc = {_id: 'drafts.home', _type: 'page', title: 'Home 2'}
  sanity.sendMutation(saved)
  await sleep(50)
  await overlay(hub, 'Home 2 typed', 1)
  await sleep(VERIFY_DELAY_MS + 250)
  // No verdict: the difference may only mean Sanity is behind.
  expect(await entry()).toMatchObject({local: 'unknown', mismatches: 0})

  // Sanity catches up, and the Live event's refetch brings a result to compare with.
  sanity.docs = [{...saved, _id: 'home'}]
  sanity.sendTags(['s1'])
  await until(async () => (await entry()).local === 'ok', 4_000)
  expect((await entry()).mismatches).toBe(0)
  expect(await title(hub)).toBe('Home 2 typed')
}, 10_000)

test('without a Live event, the query is refetched once its documents settle', async () => {
  const {hub, entry, sanity} = setup()
  await hub.query(QUERY)
  const saved: Doc = {_id: 'drafts.home', _type: 'page', title: 'Home 2'}
  sanity.sendMutation(saved)
  sanity.docs = [{...saved, _id: 'home'}]
  await sleep(50)
  await overlay(hub, 'Home 2 typed', 1)
  // Settled: 2 s after the save, then a refetch and the verification.
  await until(async () => (await entry()).local === 'ok', 5_000)
  expect(sanity.queries).toBe(2)
  expect(await title(hub)).toBe('Home 2 typed')
}, 10_000)

test('the Studio opening a document starts the mirror before any read', async () => {
  const servers = stubWebSockets()
  const {hub, sanity, stats} = setup()
  const response = await hub.fetch(
    new Request('https://hub/socket', {headers: {upgrade: 'websocket', 'x-live-edit': '1'}}),
  )
  expect(response.status).toBe(101)
  expect(servers).toHaveLength(1)
  await until(async () => (await stats()).mirrorState === 'loaded')
  expect(sanity.raw.bulk).toBe(1)
  expect(sanity.connects).toEqual({listen: 1, live: 1})
  // An edit socket is not a tab: nothing waits for events on it.
  expect((await stats()).sockets).toBe(0)
})

test('a tab socket alone does not start the mirror', async () => {
  stubWebSockets()
  const {hub, sanity, stats} = setup()
  await hub.fetch(new Request('https://hub/socket', {headers: {upgrade: 'websocket'}}))
  await sleep(100)
  expect((await stats()).mirrorState).toBe('idle')
  expect(sanity.raw.bulk).toBe(0)
})
