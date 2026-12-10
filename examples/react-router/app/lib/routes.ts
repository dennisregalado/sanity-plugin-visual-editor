import type {PageDocumentRule, SearchDocumentType, SearchRoute} from 'sanity-plugin-visual-editor'

/**
 * Which document each page shows: the same list as the Studio's `resolve.mainDocuments`
 * (`defineDocuments(MAIN_DOCUMENTS)`), so the two never drift.
 */
export const MAIN_DOCUMENTS: PageDocumentRule[] = [
  {route: '/', type: 'homepage'},
  {route: '/pages/:slug', type: 'page'},
]

/** Fixed routes the bar's link search lists. */
export const routes: SearchRoute[] = [{title: 'Home', path: '/', emoji: '🏠'}]

/** Document types the bar's link search lists, and the page each one opens. */
export const types: SearchDocumentType[] = [
  {
    type: 'page',
    title: 'Page',
    emoji: '📄',
    fields: {title: 'title', slug: 'slug.current'},
    href: (slug) => `/pages/${slug}`,
  },
]
