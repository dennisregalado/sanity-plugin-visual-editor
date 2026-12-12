/**
 * Refreshes under sustained edits: while an editor types, the page gets a refresh per keystroke
 * (live changes) and the bar's (perspective switches). The host runs them one at a time, with one
 * more for everything that arrived meanwhile, and answers each `refresh` with `refreshed` only once
 * the page shows data read after it.
 *
 * Driven through the bar's own message (`sanity-visual-editor:refresh`, from the bar's frame), which
 * takes the same path as a live change, so no preview hub is needed.
 */
import type {Page, Request} from '@playwright/test'

import {MOCK_SANITY_HOST} from '../targets.ts'
import {BAR_FRAME, enterPreview, expect, heading, test} from '../support/test.ts'

/** A page's data request: SvelteKit, Next.js (RSC), React Router, TanStack Start. */
function isData(request: Request) {
  return (
    /__data\.json|_rsc=|\.data(\?|$)|\/_serverFn\//.test(request.url()) ||
    request.headers()['rsc'] !== undefined
  )
}

async function mutate(body: unknown) {
  const response = await fetch(`${MOCK_SANITY_HOST}/__e2e/mutate`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`mutate: HTTP ${response.status}`)
}

/**
 * The page's data requests: how many started, and the most waiting for the server at once. A
 * request counts as answered once its response starts: React Router streams its data, and the
 * revalidation is done before the stream closes.
 */
function watchData(page: Page) {
  const waiting = new Set<Request>()
  const stats = {
    started: 0,
    max: 0,
    get open() {
      return waiting.size
    },
  }
  const answered = (request: Request) => waiting.delete(request)
  page.on('request', (request) => {
    if (request.frame() !== page.mainFrame() || !isData(request)) return
    stats.started++
    waiting.add(request)
    stats.max = Math.max(stats.max, waiting.size)
  })
  page.on('response', (response) => answered(response.request()))
  page.on('requestfailed', answered)
  return stats
}

test.describe('refreshes under sustained edits', () => {
  test('run one at a time, and each is answered once the newest data shows', async ({
    page,
    target,
  }) => {
    // A page of its own, so other tests' content never changes.
    const slug = `live-refresh-${target.name}`
    const id = `drafts.e2e-${slug}`
    const write = (n: number) =>
      mutate({
        document: {
          _id: id,
          _type: 'page',
          title: `Live ${n}`,
          slug: {_type: 'slug', current: slug},
        },
      })
    await write(0)
    try {
      await enterPreview(page, target, `/pages/${slug}`)
      await expect(heading(page)).toHaveText('Live 0')
      const bar = page.frame({url: /\/__visual-editor/})!
      expect(bar, BAR_FRAME).toBeTruthy()
      // Every `refreshed` the host sends the bar, with the page's heading at that moment.
      await bar.evaluate(() => {
        const acks: {at: number; text: string}[] = []
        ;(window as unknown as {__acks: typeof acks}).__acks = acks
        window.addEventListener('message', (event) => {
          if (event.data?.type !== 'sanity-visual-editor:refreshed') return
          const text = parent.document.querySelector('main h1')?.textContent ?? ''
          acks.push({at: Date.now(), text})
        })
      })
      const acks = () =>
        bar.evaluate(() => (window as unknown as {__acks: {at: number; text: string}[]}).__acks)
      const refresh = () =>
        bar.evaluate(() =>
          parent.postMessage({type: 'sanity-visual-editor:refresh'}, location.origin),
        )

      // One refresh on its own: how many data requests a refresh makes on this target.
      const data = watchData(page)
      await write(1)
      await refresh()
      await expect.poll(async () => (await acks()).length).toBe(1)
      await expect(heading(page)).toHaveText('Live 1')
      await expect.poll(() => data.open).toBe(0)
      const perRefresh = data.started
      expect(perRefresh).toBeGreaterThan(0)

      // A burst: refreshes 5 ms apart, faster than a refresh runs, with writes going on meanwhile;
      // then a last write and its refresh.
      const BURST = 20
      data.started = 0
      data.max = 0
      const burst = bar.evaluate(async (count) => {
        for (let i = 0; i < count; i++) {
          parent.postMessage({type: 'sanity-visual-editor:refresh'}, location.origin)
          await new Promise((resolve) => setTimeout(resolve, 5))
        }
      }, BURST)
      for (let n = 2; n < 2 + BURST; n++) await write(n)
      await burst
      const last = `Live ${BURST + 2}`
      await write(BURST + 2)
      await refresh()
      const lastSent = Date.now()
      await expect.poll(async () => (await acks()).length, {timeout: 20_000}).toBe(BURST + 2)
      await expect(heading(page)).toHaveText(last)
      const settled = (await acks()).at(-1)!
      console.log(
        `${target.name}: ${data.started} data requests for ${BURST + 1} refreshes ` +
          `(${perRefresh} per refresh), ${data.max} at most at once, ` +
          `last answered ${settled.at - lastSent} ms after the last request`,
      )

      // Never two refreshes at once: at most one refresh's requests in flight.
      expect(data.max).toBeLessThanOrEqual(perRefresh)
      // Coalesced: fewer refreshes than requests. How many fewer depends on how fast the server
      // answers (about half locally and in CI); without coalescing every request makes one.
      expect(data.started / perRefresh).toBeLessThanOrEqual(Math.ceil(((BURST + 1) * 3) / 4))
      // The last answer came once the page showed the last write. Next.js ends its refresh's
      // transition a moment before the new page commits when the page has no live ticket (no
      // hub in these tests), so there it may trail by a render.
      if (target.name !== 'next') expect(settled.text).toBe(last)
    } finally {
      await mutate({delete: id})
    }
  })
})
