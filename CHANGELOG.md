# sanity-plugin-visual-editor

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
