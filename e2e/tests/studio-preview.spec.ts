/**
 * `?studio-preview`: the Studio's document thumbnails frame the site with it, and get published
 * content without the bar even while the editor's browser is in preview. Only the SvelteKit handle
 * implements it (see `extraSpecs` in `targets.ts`).
 */
import {HEADINGS} from '../fixtures/dataset.ts'
import {BAR_FRAME, enterPreview, expect, heading, test} from '../support/test.ts'

test('?studio-preview serves published content without the bar, in preview', async ({
  page,
  target,
}) => {
  await enterPreview(page, target)
  await page.goto('/?studio-preview')
  await expect(heading(page)).toHaveText(HEADINGS.published)
  await expect(page.locator('[data-sanity]')).toHaveCount(0)
  await expect(page.locator(BAR_FRAME)).toHaveCount(0)

  // The session itself is untouched.
  await page.goto('/')
  await expect(heading(page)).toHaveText(HEADINGS.drafts)
})
