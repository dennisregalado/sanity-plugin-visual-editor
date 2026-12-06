import type {PageDocumentRule} from 'sanity-plugin-visual-editor'

/**
 * The README's `MAIN_DOCUMENTS`: which document each page shows. The same list as the Studio's
 * `resolve.mainDocuments` (`defineDocuments(MAIN_DOCUMENTS)`), so the two never drift.
 */
export const MAIN_DOCUMENTS: PageDocumentRule[] = [
  {route: '/', type: 'homepage'},
  {route: '/pages/:slug', type: 'page'},
]
