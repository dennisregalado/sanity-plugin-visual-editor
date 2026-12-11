/**
 * The fixed dataset the mock Sanity API serves. Every example reads the same documents, so the
 * same scenario shows the same text on every framework.
 *
 * The home page has a different heading in each layer (published, drafts, one release), so a test
 * can tell from the page which perspective the server applied.
 */

export const PROJECT_ID = 'e2etest'
export const DATASET = 'production'

/** The Studio's preview URL secret (`sanity-preview-secret=` on the enable route). */
export const STUDIO_PREVIEW_URL_SECRET = 'e2e-studio-preview-url-secret'

export const RELEASE_ID = 'rSpringSale'
export const RELEASE_TITLE = 'Spring sale'

export const HEADINGS = {
  published: 'Welcome to the store',
  drafts: 'Welcome to the store (draft)',
  release: 'Spring sale is on',
} as const

export const ABOUT_TITLES = {
  published: 'About us',
  drafts: 'About us (draft)',
} as const

/** The editor the bar's `/users/me` check sees. */
export const STUDIO_USER = {id: 'pE2eEditor', name: 'E2E Editor', email: 'editor@example.test'}

const CREATED = '2026-01-01T00:00:00Z'

function doc(fields: Record<string, unknown> & {_id: string; _type: string}) {
  return {_createdAt: CREATED, _updatedAt: CREATED, _rev: 'e2e', ...fields}
}

/**
 * The documents, every version included (`drafts.`, `versions.<release>.`), as a `raw` read
 * returns them. Called per query so the preview URL secret is always fresh (it lives an hour).
 */
export function documents(now = new Date()) {
  return [
    doc({
      _id: 'homepage',
      _type: 'homepage',
      heading: HEADINGS.published,
      sections: [{_key: 'intro', _type: 'section', title: 'Free shipping on every order'}],
    }),
    doc({
      _id: 'drafts.homepage',
      _type: 'homepage',
      heading: HEADINGS.drafts,
      sections: [{_key: 'intro', _type: 'section', title: 'Free shipping on every order'}],
    }),
    doc({
      _id: `versions.${RELEASE_ID}.homepage`,
      _type: 'homepage',
      heading: HEADINGS.release,
      sections: [{_key: 'intro', _type: 'section', title: 'Free shipping on every order'}],
    }),
    doc({
      _id: 'page-about',
      _type: 'page',
      title: ABOUT_TITLES.published,
      slug: {_type: 'slug', current: 'about'},
    }),
    doc({
      _id: 'drafts.page-about',
      _type: 'page',
      title: ABOUT_TITLES.drafts,
      slug: {_type: 'slug', current: 'about'},
    }),
    // An ASAP release: no publish date, so nothing in the menu depends on the clock.
    doc({
      _id: `_.releases.${RELEASE_ID}`,
      _type: 'system.release',
      name: RELEASE_ID,
      state: 'active',
      metadata: {title: RELEASE_TITLE, releaseType: 'asap'},
    }),
    // What the Studio writes before it opens a preview URL (`@sanity/preview-url-secret`).
    doc({
      _id: 'sanity-preview-url-secret.e2e',
      _type: 'sanity.previewUrlSecret',
      _updatedAt: now.toISOString(),
      secret: STUDIO_PREVIEW_URL_SECRET,
      studioUrl: 'http://localhost:3333/studio',
    }),
    // "Share this preview" is on, so editors can mint short links.
    doc({
      _id: 'sanity-preview-url-secret.share-access',
      _type: 'sanity.previewUrlShareAccess',
      secret: 'e2e-share-access-secret',
      studioUrl: 'http://localhost:3333/studio',
    }),
  ]
}
