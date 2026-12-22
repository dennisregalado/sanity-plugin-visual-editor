# sanity-plugin-visual-editor

## 2.9.0

### Minor Changes

- dc8a80f: The preview bar fits a phone on a site with markets. Below 540px the site's bar shows one pill, the market's flag and the page's language (`🇺🇸 EN`), that opens a dialog with the market, sharing, Hide bar and Exit preview; the perspective stays in the bar. A site without markets gets the same dialog from "…". The Visual Editor tool's bar uses the same pill with its dropdown, and "Go to page" moves into its "…" menu when there are markets. A long release title ends in an ellipsis instead of running into the buttons.

  An SVG `brand.logo` shorter than the Studio's own mark, such as a wordmark, is now centred in the bar at every width; it sat at the top of its box.

## 2.8.1

### Patch Changes

- 50ef1af: A document's location link moves the Visual Editor to its page when the Studio kept the tool mounted from an earlier visit. With Sanity's `reactActivityMode`, the tool read `?preview=` only when it first mounted, so after Exit a second document's link changed the URL but left the preview, its page pill and the document pane on the first page. The tool now follows a `?preview=` it didn't write itself, which also makes the browser's back and forward move the preview.

## 2.8.0

### Minor Changes

- 5a7c379: The preview bar shows a lost connection to the preview hub on the bar itself instead of in a toast, which the bar's frame clipped: the bar turns to the critical tone, an error icon explains it, and the toast's progress strip runs along the bar's outer edge while it reconnects. A screen reader hears the change, and "Live updates restored" when it comes back.

  The perspective switcher, the market switcher and the page picker now match the Studio's own releases control (sanity 7.1) in size, spacing, tooltips and the width animation when the label changes. The avatar opens the releases tool ("View scheduling") and a release's title opens that release. The perspective menu follows the Studio's too: a section per release type, the stack line in the row's colours, the hide-release eye on hover for every unlocked release in the stack, a lock on scheduled releases, and "Nothing matches" while filtering.

  A guest on a shared link sees the perspective as the document pane's version chip: bordered, in the perspective's tone, tinted on hover. A release's chip shows the Studio's tooltip ("As soon as possible", "Intended for …") and opens that release in the Studio; Published and Draft open the page's document in the Studio, with the pane's tooltips: when it was published (or "Not published") and when its draft was edited (or "No edits"), from new `published` and `draft` timestamps in `<basePath>/document`.

  The page an expired or unknown short link opens matches the Studio's error card in sanity 7.1: its text sits on 19.5px lines trimmed to the letters, so the title, message and button sit as close together as in the Studio, with sanity 7.1's dark-mode text colours.

## 2.7.0

### Minor Changes

- ea2545d: The Visual Editor stays cheap while the Studio keeps it mounted behind another tool (Sanity's `reactActivityMode`, on by default since sanity 7.1), and switching back stays instant:

  - **Exit** goes back to the default tool as the editor left it, as the navbar's tool links do. It used to go to the workspace's root, so the Structure tool dropped the panes it kept (a page preview in them reloaded) and built them again.
  - **The framed page lets its live connection go while hidden.** The tool tells its frame when it is hidden or shown (a new `sanity-visual-editor:visibility` message). Hidden for a minute, the page closes its socket (or stops polling) and keeps its cursor; shown again, it reconnects from there, so changes made meanwhile still arrive. A page in a background tab does the same. `subscribePreviewEvents` takes `pauseWhenHidden` (ms, or `false` to keep following) and `hidden` (an embedder's signal, see `createHiddenSignal`); `mountPreviewBarFrame` takes `onVisibilityChange`. `connectVisualEditor` and the Next.js `PreviewBarHost` wire them up.
  - **The Studio's live-edit socket closes a minute after the last document form closes** (or hides), instead of staying open and pinging for the rest of the session. The next form opens it again.
  - Shown again, the tool no longer starts over: the frame stays on the page it was on.

## 2.6.0

### Minor Changes

- bf4d272: In the Visual Editor tool, the document pane leaves out the document header's language filter (`sanity-plugin-markets`' market picker, or any other plugin's) while the preview bar shows its market picker, which switches the page and the pane together. Other Studio tools keep it, and sites without `localization` keep it everywhere.

## 2.5.0

### Minor Changes

- 730d732: Shopify-style market picker and language label in the preview bar, for sites in several languages: `localization` in `createPreviewBar` (and every adapter's options) takes the object `marketsLocalization(config)` from `sanity-plugin-markets/core` returns. The picker is a pill like the perspective switcher, with each market's flag emoji and country code (`country`, or else read from a flag `icon`), and beside it, as plain muted text, is the page's language. With more than three markets the picker gets a search field, like the perspective switcher's. It sits beside the page picker in the Visual Editor tool and beside the perspective on the site, and opens the current page in the market's language: the translation's own URL when `group`, `pageDocuments` and `search.types` can find it (`/about` → `/fr/a-propos`), else the same path under the language's prefix. New `<basePath>/language` route (`previewBar.language` on SvelteKit), and `languages` in `PreviewBarData`. Without `localization` the bar is unchanged.

## 2.4.0

### Minor Changes

- a82c730: Visual Editor on phones, and a flash when the inspector turns on.

  - Bar: narrower than 540px, the row keeps Exit, "…", the perspective, go-to-page, the inspector and Edit. The page picker becomes a search button, "Create new document" and Share move into "…", the viewport menu is hidden (the frame is already a phone's width), and a long perspective title truncates instead of pushing Edit off screen. Wider bars are unchanged.
  - Click-to-edit: when the editor turns the inspector on (its button or ⌘⇧I), every editable element on screen is outlined for about a second, so it's clear what can be clicked. Not on page loads while it stays on. The `inspector` message gains an optional `flash`, and `mountClickToEdit`'s handle a `flash()` method.

- abef3f3: Preview bar: guests on a shared `/p/<code>` link see what they were sent, and nothing they can't use. Until now a link's recipient got the editor's controls: a share menu that could never make a link (the server refuses guests, so it showed "QR code will appear here" and a disabled "Copy preview link" for good), and a perspective switcher that let them leave the perspective the link was shared in and listed every active release.

  - **Perspective badge.** A guest's bar shows the perspective as the switcher's pill without its menu ("Drafts", "Published" or the release's title, with its icon), and keeps the perspective's tone, so the bar still says what they're looking at.
  - **No share menu** for guests.
  - **Enforced on the server.** `POST <basePath>/perspective` answers `403` for a link session, as `share` already did. `loadBar` sends `guest: true` and, for a guest, only the release the perspective is on (for the badge and the tone) and no sharing state.
  - **An editor session wins.** A browser that holds both an editor session and a link session is an editor's, on every adapter (on Next.js, a link session used to block sharing for such an editor).

  Editors see no change: same switcher, same share menu, same pixels. `PreviewBarData` has a new optional `guest`; data from an older server (without it) renders the editor's bar.

## 2.3.1

### Patch Changes

- 5ee23b0: Visual Editor tool: `replaceCurrent` on the page's document now moves the preview to the new document's page, and a request without a `type` works. 2.3.0 built the handler but never gave it to the document pane, so `replaceCurrent({id})` only warned ("needs a document type here") and swaps with a type stayed in the pane.

## 2.3.0

### Minor Changes

- 7969c6a: Visual Editor: the document pane supports `usePaneRouter().replaceCurrent({id, type?, params?})`, so plugins that swap the open document (such as a document language picker registered with `document.unstable_languageFilter`) work as they do in the Structure tool. Until now the call did nothing.

  - **The page's document:** the preview goes to the new document's first page from `resolve.locations` (resolved as the "Used on N pages" banner does), and the pane follows the page there, so the preview and the pane stay in step. A document without a location is swapped in place.
  - **Any other document** (a reference opened on top, a document opened from the bar): swapped in place, and the preview stays.
  - **`routerPanesState`** now has the Structure tool's shape, one group per document in the pane (`[[{id, params}], …]`), with `groupIndex` and `siblingIndex` pointing at the shown one, so a pane can tell it was opened by document ID.
  - **`useVisualEditorNavigate()`** (new, from `/studio`): moves the preview to a path from a component in the tool, and the Studio's `?preview=` with it, as Presentation's `usePresentationNavigate`. `null` outside the tool.

  No visual changes.

## 2.2.0

### Minor Changes

- 684b7fe: Live edits keep up with typing on every framework. Until now each live change (one per keystroke) started a page refresh at once, whether or not the last one had finished. Routers drop a reload when a newer one starts, so while an editor typed, no keystroke reached the page until typing stopped (about 2.1 s into a 2 s burst), and every dropped reload still ran on the server. Next.js already queued its refreshes and was not affected.

  - **One refresh at a time.** The host (`connectVisualEditor`, `mountPreviewBarHost`, `mountPreviewBarFrame`, `/react`'s `VisualEditorHost`, React Router's `<VisualEditor>`, Next.js's `PreviewBarHost`) runs at most one refresh, and one more for every change and bar request that arrived meanwhile. Live changes and the bar's perspective switches share it. The returned host has a new `refresh()`, and `onLiveChange` receives it as its second argument. In the benchmark (20 keystrokes 100 ms apart, the hub 200 ms away), each keystroke now shows in about 0.23 s while typing goes on (the slowest 0.33 s) instead of none before 2.1 s, and the burst makes 10 refreshes instead of 20 (TanStack Start: 20 server-function requests instead of 40), on TanStack Start, SvelteKit and React Router alike.
  - **`refreshed` waits for the data.** The host answers the bar's `refresh` once the refresh's promise settles, not at once. Nothing in the bar or the Studio waited on it for anything visible, so this changes no behaviour there.
  - **TanStack Start: use `router.invalidate({sync: true})`.** Plain `invalidate()` resolves before the loaders have run, so the host can't tell when a refresh is done. The README and the example now pass `sync: true`, and give loaders' server functions the router's `abortController.signal`. Update your `VisualEditorHost`'s `refresh` the same way. SvelteKit's `refreshAll`, React Router's `revalidate()` and Next.js need no change.
  - **Reads made together go to the hub together.** `hub.query` calls started in the same moment (a loader's `Promise.all`) are sent as one request to the hub's new `POST /queries`, instead of one Durable Object round trip each. `preview(request)` returns the same hub for every loader of a request, so they batch too. A hub Worker deployed before this release answers `/queries` with 404, and the client then reads one query per request as before: redeploy the hub Worker to get batching.
  - **Asset documents are on demand by default.** `PREVIEW_HUB_ON_DEMAND_TYPES` now defaults to `product,productVariant,sanity.imageAsset,sanity.fileAsset`. Image assets (their metadata, palette and blurhash) can take most of a dataset's size and pushed hubs over `PREVIEW_HUB_MIRROR_MAX_BYTES`; pages dereference only the assets they show, which the hub fetches and keeps current. Because the hub's load query changes, a saved mirror is reloaded once after the upgrade. A custom `PREVIEW_HUB_ON_DEMAND_TYPES` replaces the defaults, as before.
  - **Refetch-only is no longer silent.** A hub over `PREVIEW_HUB_MIRROR_MAX_BYTES` logs an error saying what that costs (unsaved edits show only once saved, nothing is saved for restarts) and what to do, and every preview tab warns once in the browser console (a `notice` on the hub's events messages). The README explains the memory trade-off of raising the limit.
  - `CHANGELOG.md` now ships in the package.

  No visual changes to the bar or the Studio tool.

## 2.1.0

### Minor Changes

- cb8d71e: Preview hub: restart warm. The hub saves its mirror of the dataset to Durable Object storage, so an instance that starts after an eviction or a deploy reads the save back, asks Sanity for every document's `_rev` (one small query) and fetches only what changed, instead of downloading every document again. With 10,000 documents (12 MB), a restart downloads 0.3 MB instead of 12 MB.

  - Only documents are saved, never query results. A page's first read after a restart still comes from Sanity. A saved document is used only after its `_rev` matched Sanity's, and a second check a few seconds after `/listen` connects catches a write that landed in between. Tabs connected before the restart still get a `reset`.
  - Writes are batched every 2 s (one row per changed document) and sent unconfirmed, so tab updates are never held behind them. If storage fails, the hub carries on from memory. A save is dropped when it changes format, belongs to another dataset or configuration, goes over `PREVIEW_HUB_MIRROR_MAX_BYTES`, or goes unused for 7 days (an alarm).
  - On by default. `PREVIEW_HUB_PERSIST: "off"` turns it off. Storage writes are billed: see the README.
  - Hub instances are now named by perspective alone (`drafts`) rather than per deployed version, so a deploy finds the save. Keep `code_update_strategy: immediate` so a deploy restarts the hub on the new code at once. With persistence off, instances are named per version, as before.
  - Hubs deployed with `new_sqlite_classes`, as the README shows, need no new migration. Key-value-backed classes work too, with documents over 128 KiB left unsaved.
  - `/stats` adds `persistence` (restored, catch-up counts, restore time, rows read and written) and `startup` (time to first result and to a loaded mirror).
  - `/listen` mutations that arrive while the mirror loads are applied after the load, newest first, instead of dropped.

  No change to the bar, the Studio tool, the adapters or the wire protocol. No visual changes.

- 7ce7a35: React Router (v7, framework mode) adapter: `sanity-plugin-visual-editor/react-router` (`createReactRouterVisualEditor`) and `/react-router/client` (`<VisualEditor>`, `<PreviewBarFrame>`), with a buildable Cloudflare Workers example in `examples/react-router`. It is held to the same conformance tests as the other adapters, and the bar renders the same.

  It is a thin wrapper over the pieces TanStack Start uses: `createVisualEditorHandler` (`/server`) in React Router's loader shapes (`preview(args)`, and `loadBar(args)`, which throws a 404 outside preview), and `/react`'s `VisualEditorHost` and `PreviewBarFrame` wired to React Router's revalidation and navigation.

  `createVisualEditorHandler` gains `finalize(request, response)`, which marks pages rendered in preview `private, no-store` so shared caches never keep drafts; it now verifies a request's cookies once however many loaders read them, and without a `secret` a short link renders the "couldn't be opened" page instead of failing. `VisualEditorHost` gains `onLiveChange`.

- 2f8730e: TanStack Start support, through two framework-neutral additions that any framework without a preview mode of its own can use (no TanStack-specific entry is needed):

  - `createVisualEditorHandler` (`sanity-plugin-visual-editor/server`): the whole server as one `fetch` for the app's server entry (short links, the bar's endpoints, preview mode on and off, the preview hub's routes and WebSocket upgrades), plus `preview(request)` for loaders (the client and hub to read with) and `loadBar(request)`. Preview mode is the plugin's own signed cookies: the editor session, set by `<previewModePath>/enable` (the Studio's `previewMode.enable`, default `/api/preview-mode/enable`) after `validatePreviewUrl`, and the link session a `/p/<code>` link leaves. Only an editor session can mint short links; bar endpoints keep the same-origin checks.
  - `sanity-plugin-visual-editor/react`: `VisualEditorHost` (`connectVisualEditor` as a component, for any router) and `PreviewBarFrame` for the bar's page. The frame imports the bar through a private `package.json` `imports` entry (`#visual-editor-bar`) that resolves to a stub under `workerd`, `worker` and `node`, so the bar, Sanity UI and the Studio stay out of server builds even where Workers match `browser`.

  New example: `examples/tanstack-start` on Cloudflare Workers (Worker upload about 1.37 MiB, 325 KiB gzipped). No change to existing APIs or to the bar. No visual changes.

### Patch Changes

- 29671bb: Exiting preview on Next.js now deletes the perspective cookie. The server deleted it with `Max-Age=0`, which Next.js drops when it rewrites a route handler's `Set-Cookie` headers, so an empty session cookie stayed behind (harmless: it reads as Drafts). Cookie deletions now also carry `Expires=Thu, 01 Jan 1970 00:00:00 GMT`. Found by the new browser tests. No visual changes.
- 7b7607c: Preview hub: the first edit after the hub starts shows as fast as later ones. A query is evaluated from the hub's mirror only once its local result has matched Sanity's; until now that check waited for reads to pause and was put off while an editor typed, so the first keystrokes after a cold start, an eviction or a deploy showed only after the Studio's autosave and the Live Content API refetch (~2.1 s instead of ~30 ms in the benchmark). And when the check finally ran, it could compare the mirror with a Sanity result older than a save the mirror already had, distrust the query, and keep the page on the slow path for minutes.

  Now the check compares Sanity's result with the mirror's saved documents (without unsaved edits), so it runs while an editor types; it runs at once when an edit arrives for a query not checked yet, and the edit shows as soon as the query passes; it gives no verdict while the mirror holds a save Sanity's result may predate, waiting for a newer result instead; and the Studio opening a document starts the hub's mirror load. A local result is still used only after it matched Sanity's. No configuration and no API changes.

- 29671bb: A bar placed at the top (`position: 'top'`) no longer disappears after a menu closes. Opening a menu focuses its selected row before the bar reports the menu open, while the bar's wrapper still clips the frame, so the browser scrolled the wrapper to reveal that row; once the menu closed, the bar sat outside its own strip. The wrapper now never scrolls. Timing-dependent, so not every switch showed it; found by the new browser tests. No change to the bar's look otherwise.
- b47a7fa: Switching the bar to Published no longer crashes `vite dev` for apps on Cloudflare's Vite plugin (React Router, TanStack Start). With no preview hub to follow, the tab's WebSocket upgrade was refused with `204`; the plugin's dev proxy (miniflare) builds a `Response` with a body from a refused upgrade, which throws for a `204`, and the uncaught error ended the dev server. The upgrade is now refused with `404`. The tab can't see the status either way: it falls back to the long poll, whose `204` still stops it. Found by the browser tests.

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
