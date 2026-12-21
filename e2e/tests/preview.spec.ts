/**
 * The preview flows, the same on every target: entering preview from the Studio, switching
 * perspective, sharing and opening short links, exiting, and what published visitors get. TESTING.md
 * checks 1, 5, 6 and 8, automated.
 */
import type {Page} from '@playwright/test'

import {ABOUT_TITLES, HEADINGS, RELEASE_ID, RELEASE_TITLE} from '../fixtures/dataset.ts'
import {
  bar,
  BAR_FRAME,
  barNav,
  enterPreview,
  expect,
  heading,
  postFromPage,
  previewCookies,
  previewUrl,
  test,
} from '../support/test.ts'

/** A row of the perspective menu (its name also holds the row's eye button, if any). */
function layer(page: Page, title: string) {
  return bar(page).getByRole('menuitem', {name: new RegExp(`^${title}\\b`)})
}

test.describe('an editor from the Studio', () => {
  test('enters preview: drafts, click-to-edit attributes and the bar', async ({
    page,
    context,
    target,
  }) => {
    await enterPreview(page, target)
    await expect(heading(page)).toHaveText(HEADINGS.drafts)
    await expect(heading(page)).toHaveAttribute(
      'data-sanity',
      /id=homepage;type=homepage;path=heading/,
    )

    const cookies = await previewCookies(context)
    for (const name of target.editorCookies) expect(cookies, name).toHaveProperty(name)

    const nav = barNav(page)
    await expect(nav.getByRole('button', {name: 'Perspective: Drafts'})).toBeVisible()
    await expect(nav.getByRole('link', {name: 'Edit this page'})).toHaveAttribute(
      'href',
      '/studio/visual-editor?preview=%2F',
    )

    // On another page, the bar's Edit link opens that page in the Studio.
    await page.goto('/pages/about')
    await expect(heading(page)).toHaveText(ABOUT_TITLES.drafts)
    await expect(nav.getByRole('link', {name: 'Edit this page'})).toHaveAttribute(
      'href',
      '/studio/visual-editor?preview=%2Fpages%2Fabout',
    )
  })

  test('is refused with a wrong preview secret', async ({page, context, target}) => {
    const response = await page.goto(previewUrl(target, '/', 'not-the-secret'))
    expect(response?.status()).toBe(401)
    expect(await previewCookies(context)).toEqual({})
    await page.goto('/')
    await expect(heading(page)).toHaveText(HEADINGS.published)
    await expect(page.locator(BAR_FRAME)).toHaveCount(0)
  })

  test('switches perspective: the cookie is set and the page shows that layer', async ({
    page,
    context,
    target,
  }) => {
    await enterPreview(page, target)
    const nav = barNav(page)

    async function choose(current: string, next: string, expected: string) {
      await nav.getByRole('button', {name: `Perspective: ${current}`}).click()
      const saved = page.waitForResponse(
        (response) =>
          response.url().endsWith('/__visual-editor/perspective') &&
          response.request().method() === 'POST',
      )
      await layer(page, next).click()
      expect((await saved).status()).toBe(200)
      await expect(nav.getByRole('button', {name: `Perspective: ${next}`})).toBeVisible()
      await expect(heading(page)).toHaveText(expected)
    }

    await choose('Drafts', 'Published', HEADINGS.published)
    expect(await previewCookies(context)).toMatchObject({'sanity-preview-perspective': 'published'})

    await choose('Published', RELEASE_TITLE, HEADINGS.release)
    expect(await previewCookies(context)).toMatchObject({
      'sanity-preview-perspective': `${RELEASE_ID},drafts`,
    })

    // The choice outlives a reload: the server reads it from the cookie.
    await page.reload()
    await expect(heading(page)).toHaveText(HEADINGS.release)
    await expect(nav.getByRole('button', {name: `Perspective: ${RELEASE_TITLE}`})).toBeVisible()

    await choose(RELEASE_TITLE, 'Drafts', HEADINGS.drafts)
    expect(await previewCookies(context)).toMatchObject({'sanity-preview-perspective': 'drafts'})
  })

  test('exits preview: the bar goes and the preview cookies are cleared', async ({
    page,
    context,
    target,
  }) => {
    await enterPreview(page, target)
    await barNav(page).getByRole('button', {name: 'More preview options'}).click()
    const exited = page.waitForResponse((response) =>
      response.url().endsWith('/__visual-editor/exit'),
    )
    await bar(page).getByRole('menuitem', {name: 'Exit preview'}).click()
    expect((await exited).status()).toBe(204)

    // The page reruns its data in place: published content, no bar.
    await expect(heading(page)).toHaveText(HEADINGS.published)
    await expect(page.locator(BAR_FRAME)).toHaveCount(0)
    expect(await previewCookies(context)).toEqual({})

    await page.reload()
    await expect(heading(page)).toHaveText(HEADINGS.published)
    await expect(page.locator(BAR_FRAME)).toHaveCount(0)
  })
})

test.describe('the bar', () => {
  test('stays in its strip: the box that clips its frame never scrolls', async ({page, target}) => {
    await enterPreview(page, target)
    const strip = page.locator('[data-sanity-preview-bar]')
    const scrolled = () => strip.evaluate((element) => element.scrollTop)

    // What a focus inside the frame, below the bar, did while the strip clipped it: a top bar was
    // then scrolled out of its own strip once the menu closed.
    await strip.evaluate((element) => element.scrollTo(0, 130))
    await expect.poll(scrolled).toBe(0)

    // A menu round trip (opening the perspective menu focuses its selected row).
    await barNav(page).getByRole('button', {name: 'Perspective: Drafts'}).click()
    await layer(page, 'Published').click()
    await expect(barNav(page).getByRole('button', {name: 'Perspective: Published'})).toBeVisible()
    await page.waitForTimeout(500)
    expect(await scrolled()).toBe(0)
  })
})

test.describe('short preview links', () => {
  test('an editor shares a link; its recipient previews the same page and perspective', async ({
    page,
    target,
    newVisitor,
  }) => {
    await enterPreview(page, target)
    const nav = barNav(page)
    await nav.getByRole('button', {name: 'Perspective: Drafts'}).click()
    await layer(page, RELEASE_TITLE).click()
    await expect(heading(page)).toHaveText(HEADINGS.release)

    const minted = page.waitForResponse((response) =>
      response.url().endsWith('/__visual-editor/share'),
    )
    await nav.getByRole('button', {name: 'Share preview'}).click()
    const response = await minted
    expect(response.status()).toBe(200)
    const {url} = (await response.json()) as {url: string}
    const link = new URL(url)
    expect(link.origin).toBe(new URL(page.url()).origin)
    expect(link.pathname).toMatch(/^\/p\/[\w-]+$/)
    await expect(bar(page).locator('svg title')).toHaveText(
      `A QR Code which encodes the URL: ${url}`,
    )

    const visitor = await newVisitor()
    await visitor.goto(link.pathname)
    await expect(visitor).toHaveURL('/')
    await expect(heading(visitor)).toHaveText(HEADINGS.release)
    // The recipient sees the perspective as the document pane's version chip, which they can't
    // change: it links to the release in the Studio. In the editor's tone, and no share menu.
    const guestNav = barNav(visitor)
    const chip = guestNav.getByRole('link', {name: `Perspective: ${RELEASE_TITLE}`})
    await expect(chip).toBeVisible()
    await expect(chip).toHaveAttribute('href', new RegExp(`/releases/${RELEASE_ID}\\?`))
    await expect(guestNav.getByRole('button', {name: /^Perspective:/})).toHaveCount(0)
    await expect(guestNav.getByRole('button', {name: 'Share preview'})).toHaveCount(0)
    const editorTone = await nav.evaluate((element) => getComputedStyle(element).backgroundColor)
    await expect(guestNav).toHaveCSS('background-color', editorTone)
    const cookies = await previewCookies(visitor.context())
    for (const name of target.linkCookies) expect(cookies, name).toHaveProperty(name)
    expect(cookies['sanity-preview-perspective']).toBe(`${RELEASE_ID},drafts`)
    // A link session never holds an editor's session.
    for (const name of target.editorCookies.filter((name) => !target.linkCookies.includes(name))) {
      expect(cookies, name).not.toHaveProperty(name)
    }

    // A link's recipient can't hand out links of their own.
    const shared = await postFromPage(visitor, '/__visual-editor/share', {pathname: '/'})
    expect(shared.status).toBe(403)
    // …or leave the perspective the link was shared in.
    const switched = await postFromPage(visitor, '/__visual-editor/perspective', {
      selected: 'published',
    })
    expect(switched.status).toBe(403)
    await visitor.reload()
    await expect(heading(visitor)).toHaveText(HEADINGS.release)
  })

  test('an unknown link renders the expired-link page with a 404', async ({page}) => {
    const response = await page.goto('/p/nonexistent-e2e-check')
    expect(response?.status()).toBe(404)
    await expect(page.getByText('This preview link has expired')).toBeVisible()
    await expect(page.locator(BAR_FRAME)).toHaveCount(0)
  })
})

test.describe('a published visitor', () => {
  test('gets published content, no bar and no preview cookies', async ({newVisitor}) => {
    const page = await newVisitor()
    await page.goto('/')
    await expect(heading(page)).toHaveText(HEADINGS.published)
    await expect(page.locator('[data-sanity]')).toHaveCount(0)
    await expect(page.locator(BAR_FRAME)).toHaveCount(0)
    await page.goto('/pages/about')
    await expect(heading(page)).toHaveText(ABOUT_TITLES.published)
    expect(await previewCookies(page.context())).toEqual({})
  })

  test("can't reach the bar or its endpoints", async ({newVisitor}) => {
    const page = await newVisitor()
    const barPage = await page.goto('/__visual-editor')
    expect(barPage?.status()).toBe(404)
    await page.goto('/')
    for (const action of ['perspective', 'share']) {
      const response = await postFromPage(page, `/__visual-editor/${action}`, {
        selected: 'drafts',
        pathname: '/',
      })
      expect(response.status, action).toBe(404)
    }
    expect(await previewCookies(page.context())).toEqual({})
  })
})
