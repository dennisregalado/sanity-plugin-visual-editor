# sanity-plugin-visual-editor

## 2.0.1

### Patch Changes

- 16eb577: Preview hub: keep a projected object that has a `_type` when none of the projected fields exist, as Sanity does. The link picker's empty `anchor: {_type: "anchor"}` evaluated to `null` locally, so queries that read it (a site's header and footer) never passed verification and every edit waited ~1 s for the refetch instead of ~50 ms.

## 2.0.0

### Major Changes

- 5294e01: **Requires Sanity Studio v7.** Studio v6 is no longer supported; stay on `sanity-plugin-visual-editor@1` for a v6 Studio.

  - Peer dependencies: `sanity` `^7.0.0`, `react` and `react-dom` `^19.3.1`, `styled-components` `^6.7.0`. `engines.node` is `>=22.21`, as Studio v7 requires.
  - No change to the plugin's public API: the same entries, exports and options. No visual changes.
  - Imports follow Studio v7's new homes: `PaneRouterContext` from `sanity/_singletons`; `DocumentPane` and `StructureToolProvider` from `sanity/_dangerously_use_private_internals_that_do_not_follow_semver/structure`; `FormRow`, `useProject` and the Studio search (`SearchProvider`, `SearchPopover`, `useSearchState`), `CommandList` and `useGetI18nText` from its `/lazy` entry; `useActiveReleases` and `useTemplatePermissions` from its root. The bar's "Create new document" menu reads the workspace with `useWorkspace` (`useSource` is gone).
  - Those private entries don't follow semver, so a later Studio 7.x may need a plugin update. The plugin reaches them only from code that loads lazily: the Visual Editor tool is now loaded when it opens, and the locations banner's `FormRow` when a document form renders, so the Studio doesn't download the private `/lazy` entry with its config, before sign-in.
  - The site bar's Studio layer no longer passes `unstable_noAuthBoundary`, which `StudioProvider` dropped in v7. The layer only mounts for a signed-in editor, so nothing changes for them.

### Minor Changes

- c003ccb: Production hardening.

  **Security**

  - Next.js: `visualEditor.enableDraftMode` (for the draft-mode route, in place of `next-sanity`'s `defineEnableDraftMode`) marks the session as an editor's with a signed cookie. With a `secret` set, only such a session can mint short links; before, a link's recipient could delete a cookie to lift the limit. **Sites with a `secret` must switch the route, or the share menu answers 403.**
  - SvelteKit: `signingSecret`, a key for link sessions and live edits kept apart from the preview cookie's value. Without it, the preview secret still signs them.
  - The hub Worker accepts an optional `PREVIEW_HUB_SECRET`; pass the same value as `hubSecret`. Keep the hub off `workers.dev`.
  - Origin checks work behind a proxy that rewrites the host. The live-edit size limit counts bytes.

  **One server for every framework**

  - The bar's endpoints and the hub routes are answered by the framework-neutral server (`createVisualEditor().handle` / `handleLink`, `createPreviewRoutes`). An adapter is a `VisualEditorAdapter`. The SvelteKit and Next.js adapters are held to one conformance suite.
  - SvelteKit gains `routesPath` and `hub(event)`, matching Next.js.
  - `hub.query` reads Sanity directly when the hub fails or times out (10 s), so preview pages still render.
  - The root entry lists its exports by name (unchanged set).

  **Live preview reliability**

  - Tabs: a fallback to long polling is no longer permanent; half-open sockets are detected; reconnects on wake, with jittered backoff; Next.js live tickets are renewed before they expire.
  - Studio: live edits survive a reload or a second tab (the sequence number no longer restarts), unconfirmed edits are resent after a dropped socket, and a 503 pauses live edits instead of ending them.
  - Hub: stalled Sanity streams reconnect; a dataset over `PREVIEW_HUB_MIRROR_MAX_BYTES` (16 MB) runs refetch-only instead of exhausting memory; refetches are bounded and retried with backoff; pushed messages are capped at 1 MB; sockets are closed after 15 to 20 minutes so tabs follow a new deploy.

  No visual changes.

### Patch Changes

- e112972: Next.js: the preview bar no longer ends up in the server build. `PreviewBarFrame` and `PreviewLinkErrorFrame` load the bar from an effect, but Next bundles a client component's dynamic imports into the server output as well, so the bar, Sanity UI and the whole Studio behind the bar's Studio layer were shipped in the site's Worker. `next/client` now imports the bar through a private `package.json` `imports` entry (`#next-bar`) that resolves to the bar under the `browser` condition and to a small stub everywhere else.

  The example site's Worker upload drops from 19.8 MiB (4.3 MiB gzipped) to 6.1 MiB (1.25 MiB gzipped), within the Workers Free plan's 3 MiB limit. The browser bundle and the bar are unchanged. No visual changes.

## 1.4.0

### Minor Changes

- Set the Visual Editor tool once, on the server, for every framework (#22). `visualEditorTool` in
  `createPreviewBar` (and so `createNextVisualEditor` and `createSvelteKitVisualEditor`) is the
  tool's name, default `visual-editor`, `false` for no link. It travels in `PreviewBarData`, so
  every adapter's bar gets it with no client wiring; the client `visualEditor` option still
  overrides it, and the Studio tool fills it in from its own name.
- The bar's client options are now `PreviewBarClientOptions`, apart from the server's
  `PreviewBarOptions`; the old client name stays as a deprecated alias (#22).
- The document pane is the Visual Editor tool's alone (#22). The site bar's Edit always links to
  the tool. The site bar's undocumented pane (client options `documentPane` + `studioConfig`), its
  `E` shortcut and the `pane` / `panel` messages are removed; `documentPane` and
  `DocumentPaneOptions` stay as deprecated no-ops so existing code compiles. `studioConfig` still
  runs the site bar's Studio search and the sharing switch.
- README: the SvelteKit guide gains the bar page (`src/routes/__visual-editor/`), and both guides
  show `visualEditorTool` (#22).

## 1.3.1

### Patch Changes

- The site bar's edit button always reads "Edit" (#21). It links to the Visual Editor tool by
  default (`visual-editor`, or `{tool}` for a renamed one); `false` turns the link off. The
  "Visual Editor" / `/presentation` fallback button is removed. `PreviewBarFrame` takes `options`
  and passes them to the bar.

## 1.3.0

### Minor Changes

- Tool bar (#20): a bottom border like the document pane, the … menu next to Exit, and the new
  document button after the device switcher; the page picker stays in the middle.

## 1.2.2

### Patch Changes

- Preview hub: a stale Live API refetch no longer puts an older result back on the page after a
  newer edit or save (#16). A locally evaluated query keeps its local result when its documents
  changed in the mirror during the refetch or in the 2 s before it, and Sanity is asked again once
  they settle.
- Studio live edit: the first keystroke in a document with no draft is sent, instead of waiting
  for the Studio's save (#16).

## 1.2.1

### Patch Changes

- Next.js: one live refresh at a time (#15). `PreviewBarHost` no longer starts overlapping
  `router.refresh()` calls while an editor types: changes that arrive during a refresh run one
  more refresh when it settles, and `live()` returns a per-render stamp (`rendered`) that tells the
  tab the refreshed page has committed.

## 1.2.0

### Minor Changes

- Next.js adapter for the realtime preview hub (#13). `createNextVisualEditor()` wires the preview
  bar, the hub's site routes (`createPreviewRoutes`), signed live tickets and hub reads for the App
  Router. Server Components read through the hub in draft mode, and `PreviewBarHost` calls
  `router.refresh()` when the hub reports a change. The README gains a Next.js × Sanity ×
  Cloudflare quick start.
- Preview hub: the `PREVIEW_HUB_ON_DEMAND_TYPES` and `PREVIEW_HUB_LISTEN_EXCLUDED_TYPES` Worker
  vars replace the hard-coded product/productVariant lists, with the same defaults (#12).

### Patch Changes

- An empty secret now refuses requests instead of throwing (#13).
- Preview hub: a query whose local result mismatched Sanity is verified again after a backoff (5 s
  doubling to 5 min) instead of staying on the refetch path until the upstream reconnects (#12).
- Preview hub: long-poll replies, and WebSocket catch-up after a reconnect, carry each key's
  current result and labels as WebSocket pushes do, so the storefront can attribute a change
  instead of refreshing everything (#12).

## 1.1.0

### Minor Changes

- Releases build and publish with npm (#11). `bun.lock` is dropped and ignored: `@sanity/pkg-utils`
  picks the package manager from the lockfile, so CI (Node and npm) failed with `spawn bun ENOENT`.

## 1.0.0

### Major Changes

- The package is renamed to `sanity-plugin-visual-editor`, from `sanity-preview-bar` (#10).
- Adds the Cloudflare preview hub entry and live-status toasts (#10).
- The bar is split into the site iframe bar and the Visual Editor tool bar: more menu,
  Studio-routed preferences, exit to Studio home, page picker skeleton, CSS-centred layout and
  sturdier pane resizing (#10).
- Below 900px of tool width, the page and the document pane no longer sit side by side: the pane
  takes the page's place under the bar, and the bar's Edit toggles between them. Protocol:
  `editor-state` gains `toggle`, and the bar sends `close-editor` (#10).

### Patch Changes

- Fixes session sign-outs, stuck perspective switches, the Visual Editor skeleton and Next.js
  frames (#8).
- Share-link security: no secret for recipients, no re-sharing, same-origin paths and server-side
  expiry (#9).

## 0.x (`sanity-preview-bar`)

- **0.9.0**: Click to edit behind the Visual Editor's inspector; label and workspace menu polish
  (#7).
- **0.8.0**: Click to edit, phase 2: focus from the pane, schema labels, drift check (#6).
- **0.7.0**: Click to edit: overlay engine, edit message, pane at the path (#5).
- **0.6.0**: The Visual Editor tool: the bar on top, the site framed, the document pane on the right
  (#4). The document pane edits the page's document beside the live page; creating a new document
  from the Studio navbar's popover opens it in the pane (#3); pane side and bar position options,
  chips that switch the site, and Presentation's share menu.
- **0.5.0**: Studio layer: sign-in, presence, Studio search and page versions.
- **0.4.0**: The expired-link page, as Presentation's error card.
- **0.3.0**: Workspace menu and Studio brand tile.
- **0.2.0**: Next.js adapter. Title-only search boosts; the Sanity client is typed structurally.
- **0.1.0**: Sanity preview bar for SvelteKit.

---

Entries up to 1.4.0 are seeded from the release commits in the git history (pull request numbers
in parentheses); later entries are written by [Changesets](https://changesets.dev).
