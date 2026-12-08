---
'sanity-plugin-visual-editor': major
---

**Requires Sanity Studio v7.** Studio v6 is no longer supported; stay on `sanity-plugin-visual-editor@1` for a v6 Studio.

- Peer dependencies: `sanity` `^7.0.0`, `react` and `react-dom` `^19.3.1`, `styled-components` `^6.7.0`. `engines.node` is `>=22.21`, as Studio v7 requires.
- No change to the plugin's public API: the same entries, exports and options. No visual changes.
- Imports follow Studio v7's new homes: `PaneRouterContext` from `sanity/_singletons`; `DocumentPane` and `StructureToolProvider` from `sanity/_dangerously_use_private_internals_that_do_not_follow_semver/structure`; `FormRow`, `useProject` and the Studio search (`SearchProvider`, `SearchPopover`, `useSearchState`), `CommandList` and `useGetI18nText` from its `/lazy` entry; `useActiveReleases` and `useTemplatePermissions` from its root. The bar's "Create new document" menu reads the workspace with `useWorkspace` (`useSource` is gone).
- Those private entries don't follow semver, so a later Studio 7.x may need a plugin update. The plugin reaches them only from code that loads lazily: the Visual Editor tool is now loaded when it opens, and the locations banner's `FormRow` when a document form renders, so the Studio doesn't download the private `/lazy` entry with its config, before sign-in.
- The site bar's Studio layer no longer passes `unstable_noAuthBoundary`, which `StudioProvider` dropped in v7. The layer only mounts for a signed-in editor, so nothing changes for them.
