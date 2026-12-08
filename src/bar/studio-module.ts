/**
 * The parts of `sanity` the bar's Studio layer uses, each from where Studio v7 exports it.
 *
 * The bar is framework-neutral and never imports `sanity` itself: inside the Studio the Visual
 * Editor tool hands it this object, and on the site `StudioLayer` loads this module lazily (with
 * the project's Studio config) once an editor is signed in. Several of these names are Studio
 * internals that left the `sanity` root in v7. The bar reaches them only through this module, which
 * is always loaded lazily, so the Studio never downloads the private entries with its config.
 */
import {
  StudioProvider,
  useClient,
  useCurrentUser,
  useDocumentPreviewStore,
  useSchema,
  useWorkspace,
} from 'sanity'
import {useTemplatePermissions} from 'sanity/_dangerously_use_private_internals_that_do_not_follow_semver'
import {
  CommandList,
  SearchPopover,
  SearchProvider,
  useGetI18nText,
  useSearchState,
} from 'sanity/_dangerously_use_private_internals_that_do_not_follow_semver/lazy'

export const studioModule = {
  // Public (`sanity`)
  StudioProvider,
  useClient,
  useCurrentUser,
  useDocumentPreviewStore,
  useSchema,
  useWorkspace,
  // Private (`sanity/_dangerously_use_private_internals_that_do_not_follow_semver`)
  useTemplatePermissions,
  // Private (`…/lazy`)
  CommandList,
  SearchPopover,
  SearchProvider,
  useGetI18nText,
  useSearchState,
}

export type StudioModule = typeof studioModule
