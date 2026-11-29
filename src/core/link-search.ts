/**
 * The bar's search config: the site's fixed routes and the document types that have pages. The
 * Studio's own search (Studio layer) is filtered to these types, and `/resolve` turns a picked
 * document into its page with `fields.slug`, `filter` and `href`.
 */

/** A fixed page with no document behind it, such as the homepage or the cart. */
export type SearchRoute = {
  title: string
  path: string
  /** Shown in place of a thumbnail. */
  emoji?: string
}

/** A document type the search lists, and how its documents become links. */
export type SearchDocumentType = {
  /** The schema type name (`_type`). */
  type: string
  /** The schema type's title: the result badge and the types filter label. */
  title: string
  /** Shown when a document has no image. */
  emoji?: string
  /**
   * GROQ expressions, evaluated per document. `title` and `slug` are required; a document without a
   * slug is left out (it has no page to open).
   * @example { title: 'store.title', slug: 'store.slug.current', image: 'store.previewImageUrl' }
   */
  fields: {
    title: string
    slug: string
    subtitle?: string
    /** An image URL: Sanity and Shopify CDN URLs are resized for the 33px thumbnail. */
    image?: string
  }
  /**
   * Plain field paths to boost, like the Studio's preview fields (title 10, subtitle 5). Defaults
   * to `fields.title` and `fields.subtitle`; set this when those are computed expressions, and
   * `subtitle: null` to boost the title only.
   */
  boost?: {title?: string; subtitle?: string | null}
  /** An extra GROQ filter, e.g. `store.isDeleted != true`. */
  filter?: string
  /** The page a document opens, from its slug. */
  href: (slug: string) => string
}

export type SearchConfig = {
  routes?: SearchRoute[]
  types?: SearchDocumentType[]
}

/** `'route'` stands for the fixed routes; anything else is a document type name. */
export type SearchKind = string
export const ROUTE_KIND = 'route'

/** The types filter, as the bar receives it: serializable, no functions. */
export type SearchKindOption = {kind: SearchKind; title: string}

/** The kinds the bar can filter by: routes first (when there are any), then each type. */
export function searchKinds(config: SearchConfig): SearchKindOption[] {
  return [
    ...(config.routes?.length ? [{kind: ROUTE_KIND, title: 'Route'}] : []),
    ...(config.types ?? []).map((type) => ({kind: type.type, title: type.title})),
  ]
}
