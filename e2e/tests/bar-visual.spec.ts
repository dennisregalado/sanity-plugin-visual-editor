/**
 * Screenshots of the bar in its main states, compared at two levels:
 *
 * - Shared by every target (`bar-<state>-perspective.png`, `bar-<state>-actions.png`): the
 *   perspective switcher and the action buttons, the parts of the bar no example option changes.
 *   The bar is the same package on every framework, so these must be the same pixels everywhere;
 *   a target that drifts fails here.
 * - Per placement (`<state>-top.png`, `<state>-bottom.png`): the whole strip, and the window with
 *   each menu open. Where the bar sits changes its border and the direction menus open, so these
 *   are shared by the targets that place the bar alike (with the same options: search on for every
 *   top bar today, off for the bottom one).
 *
 * Kept stable: fixed viewport and scale, Inter served from a pinned package, animations and
 * reduced motion off, no live-updates toast, the page under the bar hidden, no hover or focus
 * highlight left on a menu, and the share menu's QR code (a fresh random link each time) hidden.
 * (Playwright's own `mask` fails on the bar's same-origin frame: "Sharing constructed stylesheets in multiple documents".)
 */
import type {Locator, Page} from '@playwright/test'

import {RELEASE_TITLE} from '../fixtures/dataset.ts'
import {stubLiveTransport} from '../support/browser.ts'
import {bar, barNav, enterPreview, expect, postFromPage, test} from '../support/test.ts'
import type {Target} from '../targets.ts'

test.beforeEach(async ({context}) => {
  await stubLiveTransport(context)
})

/**
 * The bar's frame, alone: the site's own content hidden, every Inter weight loaded. In `next dev`
 * the bar's page is a Next page, so Next's dev-tools badge is drawn inside the frame: hidden too.
 */
async function isolateBar(page: Page, target: Target) {
  await page.addStyleTag({
    content: `body > :not([data-sanity-preview-bar]) { visibility: hidden !important; }
      nextjs-portal { display: none !important; }`,
  })
  const loaded = await bar(page)
    .locator('html')
    .evaluate(async () => {
      const style = document.createElement('style')
      style.textContent = 'nextjs-portal { display: none !important; }'
      document.head.append(style)
      const weights = ['400', '500', '600']
      await Promise.all(weights.map((weight) => document.fonts.load(`${weight} 13px Inter`)))
      await document.fonts.ready
      return weights.every((weight) => document.fonts.check(`${weight} 13px Inter`))
    })
  expect(loaded, 'Inter loaded in the bar').toBe(true)

  const box = await barStrip(page).boundingBox()
  const atTop = box?.y === 0
  expect(atTop ? 'top' : 'bottom', 'where the bar sits').toBe(target.barPosition)
}

/**
 * Inside the bar's frame (transparent and full height) but clear of the bar and of every menu,
 * so no tooltip or hover highlight shows.
 */
async function parkPointer(page: Page) {
  await page.mouse.move(40, Math.round(page.viewportSize()!.height / 2))
}

function barStrip(page: Page) {
  return page.locator('[data-sanity-preview-bar]')
}

/** The perspective switcher (its pill), in the middle of the bar. */
function perspectiveGroup(page: Page) {
  return bar(page).locator('.preview-bar-center > *')
}

/** Share, more, and Edit (or Sign in), at the end of the bar. */
function actionsGroup(page: Page) {
  return bar(page).locator('.preview-bar-end')
}

/** The open menu's popover. A closed one can stay in the DOM, invisible, so only visible count. */
function openMenu(page: Page): Locator {
  return bar(page).locator('[data-ui="MenuButton__popover"]').filter({visible: true})
}

/**
 * Leaves an open menu with no item highlighted. Which item a freshly opened menu highlights
 * depends on timing inside Sanity UI; pointing at an item and away clears it either way.
 */
async function settleMenu(page: Page) {
  await expect(openMenu(page)).toBeVisible()
  await bar(page).getByRole('menuitem').first().hover()
  await parkPointer(page)
}

async function expectBar(page: Page, target: Target, state: string) {
  await parkPointer(page)
  await expect(perspectiveGroup(page)).toHaveScreenshot(`${state}-perspective.png`)
  await expect(actionsGroup(page)).toHaveScreenshot(`${state}-actions.png`)
  await expect(barStrip(page)).toHaveScreenshot(`${state}-${target.barPosition}.png`)
}

async function expectMenu(page: Page, target: Target, state: string) {
  await settleMenu(page)
  await expect(page).toHaveScreenshot(`${state}-${target.barPosition}.png`)
}

/** Hides the QR code (it encodes a new random link each time) and the mark over it. */
async function hideQrCode(page: Page) {
  await bar(page)
    .locator('html')
    .evaluate(() => {
      const style = document.createElement('style')
      style.textContent =
        '[data-ui="Card"]:has(> svg > title) > * { visibility: hidden !important; }'
      document.head.append(style)
    })
}

async function choosePerspective(page: Page, current: string, next: string) {
  await barNav(page)
    .getByRole('button', {name: `Perspective: ${current}`})
    .click()
  await bar(page)
    .getByRole('menuitem', {name: new RegExp(`^${next}\\b`)})
    .click()
  await expect(barNav(page).getByRole('button', {name: `Perspective: ${next}`})).toBeVisible()
  await expect(openMenu(page)).toHaveCount(0)
}

test.describe('signed-in editor', () => {
  test('bar in each perspective', async ({page, target}) => {
    await enterPreview(page, target)
    await isolateBar(page, target)
    await expectBar(page, target, 'bar-drafts')

    await choosePerspective(page, 'Drafts', 'Published')
    await expectBar(page, target, 'bar-published')

    await choosePerspective(page, 'Published', RELEASE_TITLE)
    await expectBar(page, target, 'bar-release')
  })

  test('perspective menu open', async ({page, target}) => {
    await enterPreview(page, target)
    await isolateBar(page, target)
    await barNav(page).getByRole('button', {name: 'Perspective: Drafts'}).click()
    await expectMenu(page, target, 'perspective-menu')
  })

  test('share menu open, with its link', async ({page, target}) => {
    await enterPreview(page, target)
    await isolateBar(page, target)
    await barNav(page).getByRole('button', {name: 'Share preview'}).click()
    await expect(bar(page).locator('svg > title')).toHaveText(/^A QR Code which encodes the URL: /)
    await hideQrCode(page)
    await expectMenu(page, target, 'share-menu')
  })

  test('more menu open', async ({page, target}) => {
    await enterPreview(page, target)
    await isolateBar(page, target)
    await barNav(page).getByRole('button', {name: 'More preview options'}).click()
    await expectMenu(page, target, 'more-menu')
  })
})

test.describe('narrow window', () => {
  test.use({viewport: {width: 390, height: 720}})

  test('bar without labels', async ({page, target}) => {
    await enterPreview(page, target)
    await isolateBar(page, target)
    await expectBar(page, target, 'bar-narrow')
  })
})

test.describe('editor signed out of the Studio', () => {
  test.use({studioSession: 'signed-out'})

  test('bar with the sign-in button', async ({page, target}) => {
    await enterPreview(page, target)
    await expect(barNav(page).getByRole('button', {name: 'Sign in'})).toBeVisible()
    await isolateBar(page, target)
    await expectBar(page, target, 'bar-signed-out')
  })
})

test.describe('guest on a shared link', () => {
  test('bar with the perspective badge, in the release tone, without sharing', async ({
    page,
    target,
    newVisitor,
  }) => {
    await enterPreview(page, target)
    await choosePerspective(page, 'Drafts', RELEASE_TITLE)
    const switcher = await perspectiveGroup(page).boundingBox()
    const shared = await postFromPage(page, '/__visual-editor/share', {pathname: '/'})
    expect(shared.status).toBe(200)
    const {url} = JSON.parse(shared.body) as {url: string}

    const guest = await newVisitor()
    await stubLiveTransport(guest.context())
    await guest.goto(new URL(url).pathname)
    await expect(
      barNav(guest).getByRole('link', {name: `Perspective: ${RELEASE_TITLE}`}),
    ).toBeVisible()
    await isolateBar(guest, target)
    // The chip (the document pane's, shorter than the switcher) stands on the switcher's centre line.
    const chip = await perspectiveGroup(guest).boundingBox()
    expect(chip && switcher && chip.y + chip.height / 2).toBeCloseTo(
      switcher ? switcher.y + switcher.height / 2 : NaN,
      0,
    )
    await parkPointer(guest)
    await expect(perspectiveGroup(guest)).toHaveScreenshot('bar-guest-perspective.png')
    await expect(actionsGroup(guest)).toHaveScreenshot('bar-guest-actions.png')
  })
})
