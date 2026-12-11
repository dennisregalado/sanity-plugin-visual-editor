/**
 * The suite's `test`: Playwright's, with the target under test, an isolated browser context, and
 * helpers for the flows every adapter shares.
 */
import {test as base, expect, type BrowserContext, type Page} from '@playwright/test'

import {STUDIO_PREVIEW_URL_SECRET} from '../fixtures/dataset.ts'
import {PREVIEW_COOKIES, type Target} from '../targets.ts'
import {isolateContext, type StudioSession} from './browser.ts'

export {expect}

type Options = {
  /** Set per project in `playwright.config.ts`. */
  target: Target
  /** What the bar's Studio session check answers. */
  studioSession: StudioSession
}

type Fixtures = {
  /**
   * Keeps the test's browser off the network (see `isolateContext`), then checks it never tried
   * to leave: the external requests it attempted, which must stay none.
   */
  isolation: string[]
  /** A second, separate browser (no cookies): a link's recipient, or a published visitor. */
  newVisitor: () => Promise<Page>
}

export const test = base.extend<Fixtures & Options>({
  target: [undefined as unknown as Target, {option: true}],
  studioSession: ['signed-in', {option: true}],

  isolation: [
    async ({context, studioSession}, use) => {
      const {unexpected} = await isolateContext(context, {session: studioSession})
      await use(unexpected)
      expect(unexpected, 'requests that would have left the machine').toEqual([])
    },
    {auto: true},
  ],

  newVisitor: async ({browser, baseURL}, use) => {
    const contexts: BrowserContext[] = []
    const unexpected: string[] = []
    await use(async () => {
      const context = await browser.newContext({baseURL})
      contexts.push(context)
      unexpected.push(...(await isolateContext(context, {session: 'signed-out'})).unexpected)
      return context.newPage()
    })
    for (const context of contexts) await context.close()
    expect(unexpected, 'requests that would have left the machine').toEqual([])
  },
})

/** The bar's frame: the host mounts it in the top window while preview is on. */
export const BAR_FRAME = 'iframe[title="Sanity preview bar"]'

export function bar(page: Page) {
  return page.frameLocator(BAR_FRAME)
}

/** The bar itself, once it has rendered. */
export function barNav(page: Page) {
  return bar(page).getByRole('navigation', {name: 'Sanity preview'})
}

/** The home page's heading: a different text in each perspective (see the fixtures). */
export function heading(page: Page) {
  return page.locator('main h1')
}

/** The URL the Studio opens to turn preview on: the target's enable route with its secret. */
export function previewUrl(target: Target, pathname = '/', secret = STUDIO_PREVIEW_URL_SECRET) {
  const params = new URLSearchParams({
    'sanity-preview-secret': secret,
    'sanity-preview-pathname': pathname,
  })
  return `${target.enablePath}?${params}`
}

/** Turns preview on as an editor arriving from the Studio, and waits for the bar. */
export async function enterPreview(page: Page, target: Target, pathname = '/') {
  await page.goto(previewUrl(target, pathname))
  await expect(page).toHaveURL(pathname)
  await expect(barNav(page)).toBeVisible()
}

/** The preview cookies this browser holds, by name (values decoded). */
export async function previewCookies(context: BrowserContext) {
  const cookies = await context.cookies()
  return Object.fromEntries(
    cookies
      .filter((cookie) => PREVIEW_COOKIES.includes(cookie.name))
      .map((cookie) => [cookie.name, decodeURIComponent(cookie.value)]),
  )
}

/** POSTs from the page, as the bar does: same origin, with the page's cookies. */
export function postFromPage(page: Page, path: string, body: unknown) {
  return page.evaluate(
    async ({path, body}) => {
      const response = await fetch(path, {
        method: 'POST',
        headers: {'content-type': 'application/json'},
        body: JSON.stringify(body),
      })
      return {status: response.status, body: await response.text()}
    },
    {path, body},
  )
}
