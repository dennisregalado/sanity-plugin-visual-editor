/**
 * Loads `studioModule` for the site bar's Studio layer, without importing anything from `sanity` by
 * name.
 *
 * The site bar ships in storefronts that may not install `sanity` (an optional peer) or that pull
 * in another version through a dependency. Bundlers check named imports at build time, even in a
 * chunk that only loads later, so `studio-module`'s static imports would fail those builds. Here
 * the entries are imported whole and the names are picked at run time, as the bar's earlier
 * `import('sanity')` did; they are only loaded once a Studio config is, so `sanity` is installed.
 */
import type {StudioModule} from './studio-module'

/** Where Studio v7 exports each name `studioModule` holds. A test keeps this in step with it. */
export const STUDIO_MODULE_SOURCES = {
  sanity: [
    'StudioProvider',
    'useClient',
    'useCurrentUser',
    'useDocumentPreviewStore',
    'useSchema',
    'useWorkspace',
  ],
  internals: ['useTemplatePermissions'],
  lazy: ['CommandList', 'SearchPopover', 'SearchProvider', 'useGetI18nText', 'useSearchState'],
} as const

export async function loadStudioModule(): Promise<StudioModule> {
  const [sanity, internals, lazy] = await Promise.all([
    import('sanity'),
    import('sanity/_dangerously_use_private_internals_that_do_not_follow_semver'),
    import('sanity/_dangerously_use_private_internals_that_do_not_follow_semver/lazy'),
  ])
  const entries: Record<keyof typeof STUDIO_MODULE_SOURCES, Record<string, unknown>> = {
    sanity,
    internals,
    lazy,
  }
  const picked: Record<string, unknown> = {}
  for (const [entry, names] of Object.entries(STUDIO_MODULE_SOURCES)) {
    for (const name of names) {
      const value = entries[entry as keyof typeof entries][name]
      if (value === undefined)
        throw new Error(
          `sanity-visual-editor: \`${name}\` is missing from the installed \`sanity\`; the bar needs Sanity Studio v7`,
        )
      picked[name] = value
    }
  }
  return picked as StudioModule
}
