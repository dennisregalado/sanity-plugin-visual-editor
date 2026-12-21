import type {ReactNode} from 'react'
import type {PreviewBarLanguage} from './languages'
import type {SearchKindOption} from './link-search'
import type {ReleaseDocument} from './perspective'

/** How the bar shows the project: the Studio navbar's mark and workspace title. */
export type PreviewBarBrand = {
  /** The workspace title, e.g. "Acme". */
  title: string
  /**
   * The mark beside it, drawn like the Studio's workspace icon: inline `<svg …>` markup (use
   * `fill="currentColor"` to follow the bar's text colour) or an image URL.
   */
  logo?: string
  /**
   * The Studio's own workspace icon, used in place of `logo` when the bar renders inside the Studio
   * (the Visual Editor tool). Not serializable, so never set on the server.
   */
  icon?: ReactNode
  /**
   * The Sanity project's name, shown above the title in the workspace menu (the Studio reads it
   * from the management API with the editor's session, which the bar doesn't have).
   */
  project?: string
}

/** Everything the framed bar renders from. Serializable: the server hands it to the page. */
export type PreviewBarData = {
  brand: PreviewBarBrand
  /** Where the embedded Studio lives, e.g. `/studio`. */
  studioPath: string
  /**
   * The Visual Editor tool's name in the Studio, for the bar's Edit link: `visual-editor` unless
   * renamed, `null` for no link. Omitted (data from an older server or built by hand) means the
   * default name.
   */
  visualEditorTool?: string | null
  /** The Sanity project ID, for the workspace menu's "Manage project" and "Invite members". */
  projectId: string | null
  /** The bar's route; its endpoints live under it. */
  basePath: string
  releases: ReleaseDocument[]
  releasesError: boolean
  /** Short links are configured and Presentation's "Share this preview" is on. */
  sharing: boolean
  /** Short links are configured at all. */
  links: boolean
  /** The serialized perspective cookie value the server applied to this request. */
  perspective: string
  /** `pageDocuments` is configured, so the bar can show the page's document status. */
  pageDocuments: boolean
  /** The search's type filter, or `null` when search is off. */
  search: SearchKindOption[] | null
  /**
   * Preview came from opening a short link (no editor session): the bar shows the perspective as a
   * badge that can't be changed, and no share menu. `releases` then holds only the release the
   * perspective is on. Omitted (data from an older server or built by hand) means an editor.
   */
  guest?: boolean
  /**
   * The site's languages, for the language menu (`localization` in `createPreviewBar`); `null`
   * for none. Omitted (the Visual Editor tool's bar, built in the Studio, or data from an older
   * server) means the bar asks `<basePath>/language`.
   */
  languages?: PreviewBarLanguage[] | null
}

/** What the expired-link page renders from. */
export type PreviewLinkErrorData = {
  brand: PreviewBarBrand
  /** `true` for an unknown or expired link (404); `false` when links couldn't be read (503). */
  expired: boolean
  /** Where "Open Studio" leads; defaults to `/studio`. */
  studioPath?: string
}
