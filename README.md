# sanity-plugin-visual-editor

Visual Editor, preview bar, click-to-edit overlays, short preview links, and Cloudflare realtime live edits for **Sanity + SvelteKit**, **Next.js** and **TanStack Start**.

## What you get

- **Studio Visual Editor (`sanity-plugin-visual-editor/studio`)**: Replaces Presentation with a unified toolbar, desktop/tablet/mobile viewport switcher, document pane, `defineLocations` / `defineDocuments`, and automatic keystroke-level **live edits** (including Portable Text).
- **One-stop server handler (`sanity-plugin-visual-editor/sveltekit`)**: One `createSvelteKitVisualEditor(config)` + `visualEditor.handle` in `hooks.server.ts` handles perspective cookies, `?studio-preview` bypass, `/__visual-editor/*` endpoints, `/p/<code>` short preview links (with customizable error HTML), `/api/preview/*` live-edit sessions, and Cloudflare WebSocket `101` upgrades.
- **One-call storefront client (`sanity-plugin-visual-editor/host`)**: `connectVisualEditor(...)` mounts the preview bar or Visual Editor click-to-edit overlay and subscribes to realtime hub invalidations.
- **Zero-dependency annotations (`sanity-plugin-visual-editor`)**: `sanityAttr(doc, path, { enabled })` and `createSanityAttr(doc, { enabled })` emit `data-sanity` attributes for click-to-edit overlays.
- **Cloudflare Realtime Hub (`sanity-plugin-visual-editor/cloudflare`)**: Drop-in `PreviewHub` Durable Object + Worker entry for sub-second draft updates across all tabs.

## Install

```bash
bun add sanity-plugin-visual-editor
# The hub Worker also evaluates GROQ locally:
bun add groq-js
```

### Compatibility

| Requirement       | Version                                                                |
| ----------------- | ---------------------------------------------------------------------- |
| Sanity Studio     | **v7** (`sanity@^7`). Studio v6 needs `sanity-plugin-visual-editor@1`. |
| React / React DOM | `^19.3.1`                                                              |
| styled-components | `^6.7.0`                                                               |
| Node.js           | `>=22.21`                                                              |

Upgrading a Studio from v6? Follow Sanity's [v6 to v7 guide](https://www.sanity.io/docs/help/v6-to-v7), then install this plugin's v2:

```bash
bun add sanity@^7 react@^19.3.1 react-dom@^19.3.1 styled-components@^6.7.0 sanity-plugin-visual-editor@^2
```

Complete, buildable apps for each guide live in [`examples/sveltekit`](./examples/sveltekit), [`examples/next`](./examples/next), [`examples/tanstack-start`](./examples/tanstack-start) and [`examples/react-router`](./examples/react-router); CI builds them on every change. The snippets below show the wiring; the examples define everything around it (the Sanity client, env vars, route lists, Worker configs).

## Quick Start (SvelteKit × Sanity × Cloudflare)

### 1. Sanity Studio (`sanity.studio.ts`)

```ts
import {defineConfig} from 'sanity'
import {defineDocuments, defineLocations, visualEditor} from 'sanity-plugin-visual-editor/studio'

export default defineConfig({
  // ...
  plugins: [
    visualEditor({
      previewUrl: {initial: '/', previewMode: {enable: '/preview/enable'}},
      resolve: {
        mainDocuments: defineDocuments([
          {route: '/', type: 'homepage'},
          {route: '/pages/:slug', type: 'page'},
        ]),
        locations: {
          page: defineLocations({
            select: {title: 'title', slug: 'slug.current'},
            resolve: (doc) => ({
              locations: [{title: doc?.title || 'Untitled', href: `/pages/${doc?.slug}`}],
            }),
          }),
        },
      },
      // Live edits are enabled by default; pass `liveEdit: false` to disable.
    }),
  ],
})
```

#### Plugins in the document pane

The Visual Editor's document pane is the Studio's own, with a pane router that supports `usePaneRouter().replaceCurrent({id, type?, params?})`, so plugins that swap the open document (a document language picker registered with `document.unstable_languageFilter`, for example) work as in the Structure tool:

- On the page's document (the one `resolve.mainDocuments` gives for the page), the preview goes to the new document's first page from `resolve.locations`, and the pane follows the page to the new document. A document without a location is swapped in place, and the preview stays.
- On any other document (a reference opened on top, a document opened from the bar), the pane swaps it in place.

`routerPanesState` has the Structure tool's shape, one group per document in the pane (`[[{id, params}], …]`), with `groupIndex` and `siblingIndex` pointing at the shown one. To move the preview from a component in the tool, use `useVisualEditorNavigate()` (`null` outside the tool), as Presentation's `usePresentationNavigate`:

```tsx
import {useVisualEditorNavigate} from 'sanity-plugin-visual-editor/studio'

const navigate = useVisualEditorNavigate()
navigate?.('/fr/about') // the preview, `?preview=` and the pane follow
```

### 2. Server Config (`src/lib/server/visual-editor.ts`)

```ts
import {env} from 'cloudflare:workers'
import {SANITY_PREVIEW_SECRET, VISUAL_EDITOR_SECRET} from '$app/env/private'
import {serverClient} from '$sanity/client.server'
import {kvStore, type PreviewHubFetcher} from 'sanity-plugin-visual-editor/server'
import {createSvelteKitVisualEditor} from 'sanity-plugin-visual-editor/sveltekit'

export const visualEditor = createSvelteKitVisualEditor({
  secret: () => SANITY_PREVIEW_SECRET, // the `handlePreviewMode` secret
  // Signs short-link sessions and live edits. Any long random string, kept apart from `secret`,
  // which every editor's browser holds as its preview cookie.
  signingSecret: () => VISUAL_EDITOR_SECRET,
  client: serverClient,
  brand: {title: 'My Store'},
  studioPath: '/studio',
  // visualEditorTool: 'editor', // only if `visualEditor({name: 'editor'})` renamed the tool
  pageDocuments: MAIN_DOCUMENTS,
  search: {routes, types},
  links: {store: () => kvStore(env.PREVIEW_LINKS)},
  hub: () => env.PREVIEW_HUB as PreviewHubFetcher | undefined,
  hubSecret: () => env.PREVIEW_HUB_SECRET, // the hub Worker's PREVIEW_HUB_SECRET
  // Optional: customize expired / unavailable `/p/<code>` HTML screens
  // renderLinkError: ({expired, brand}) => `<html>...</html>`,
})
```

`MAIN_DOCUMENTS` is the Studio's `resolve.mainDocuments` list (`PageDocumentRule[]`), and `routes` / `types` feed the bar's search (`SearchRoute[]`, `SearchDocumentType[]`); all three types come from the root entry. See [`examples/sveltekit/src/lib/routes.ts`](./examples/sveltekit/src/lib/routes.ts).

### 3. Server Hook (`src/hooks.server.ts`)

```ts
import {sequence} from '@sveltejs/kit/hooks'
import {handlePreviewMode} from '@sanity/sveltekit/preview'
import {SANITY_PREVIEW_SECRET} from '$app/env/private'
import {serverClient} from '$sanity/client.server'
import {visualEditor} from '$lib/server/visual-editor'

// The same secret as the visual editor's `secret`.
const handleSanity = handlePreviewMode({
  client: serverClient,
  preview: {secret: SANITY_PREVIEW_SECRET},
})

export const handle = sequence(handleSanity, visualEditor.handle)
```

`handlePreviewMode` must come first: without it, preview stays off and the handle logs a warning. The site Worker needs `"compatibility_flags": ["nodejs_compat"]`.

### 4. Preview Bar Page (`src/routes/__visual-editor/`)

The bar's own page, which the storefront frames over itself in draft mode. Its data carries the server config (Studio path, Visual Editor tool, releases, …), so the page passes nothing else.

```ts
// src/routes/__visual-editor/+page.server.ts
import {visualEditor} from '$lib/server/visual-editor'

export const load = visualEditor.loadBar
```

```svelte
<!-- src/routes/__visual-editor/+page.svelte -->
<script lang="ts">
  let {data} = $props()
  let element: HTMLDivElement

  // Remounts when `data` changes, as Next.js's `PreviewBarFrame` does.
  $effect(() => {
    const barData = data
    let cancelled = false
    let unmount: (() => void) | undefined
    import('sanity-plugin-visual-editor/bar').then(({mountPreviewBar}) => {
      if (!cancelled) unmount = mountPreviewBar(element, barData)
    })
    return () => {
      cancelled = true
      unmount?.()
    }
  })
</script>

<div bind:this={element} style="height: 100%"></div>
```

The frame is transparent, so keep site chrome (headers, footers) out of this route's layout, for example with a route group.

### 5. Storefront Layout (`src/routes/+layout.svelte`)

```svelte
<script lang="ts">
  import {goto, refreshAll} from '$app/navigation'
  import {page} from '$app/state'
  import type {PreviewBarHost} from 'sanity-plugin-visual-editor/host'

  // `+layout.server.ts`: `load = ({locals}) => ({preview: locals.sanity.previewEnabled})`
  let {data, children} = $props()
  const preview = $derived(data.preview)

  let host: PreviewBarHost | undefined = $state.raw()
  $effect(() => {
    if (!preview) return
    let cancelled = false
    import('sanity-plugin-visual-editor/host').then(({connectVisualEditor}) => {
      if (cancelled) return
      host = connectVisualEditor({
        enabled: true,
        position: 'top',
        refresh: refreshAll,
        navigate: (href) => goto(href),
      })
    })
    return () => {
      cancelled = true
      host?.destroy()
      host = undefined
    }
  })
  $effect(() => host?.setPath(page.url.pathname + page.url.search))
</script>

{@render children()}
```

`refresh` runs one at a time: while an editor types, the changes that arrive during a refresh are picked up by one more, and the bar's perspective switch waits its turn too. So `refresh` should return a promise that settles once the new data is on the page, as `refreshAll` does. An `onLiveChange(change, refresh)` handler replaces the default refresh for live changes; call the `refresh` it is given to keep them one at a time.

### 6. Click-to-Edit Annotations

```svelte
<script lang="ts">
  import {sanityAttr} from 'sanity-plugin-visual-editor'
</script>

<h1 {...sanityAttr(pageDoc, 'heading', {enabled: preview})}>
  {pageDoc.heading}
</h1>

<section {...sanityAttr(pageDoc, ['sections', {_key: section._key}, 'title'], {enabled: preview})}>
  ...
</section>
```

### 7. Cloudflare Realtime Preview Hub Worker (`workers/preview-hub/src/index.ts`)

```ts
export {PreviewHub, default} from 'sanity-plugin-visual-editor/cloudflare'
```

```jsonc
// workers/preview-hub/wrangler.jsonc
{
  "name": "preview-hub",
  "main": "src/index.ts",
  "workers_dev": false,
  "preview_urls": false,
  "durable_objects": {
    "bindings": [{"name": "PREVIEW_HUB", "class_name": "PreviewHub"}],
    "code_update_strategy": {"mode": "immediate"},
  },
  // SQLite-backed: the hub saves its mirror here between restarts (see "Restarts" below).
  "migrations": [{"tag": "v1", "new_sqlite_classes": ["PreviewHub"]}],
  "version_metadata": {"binding": "CF_VERSION_METADATA"},
  "vars": {
    "SANITY_PROJECT_ID": "…",
    "SANITY_DATASET": "production",
    "SANITY_API_VERSION": "2025-02-19",
  },
  // Secrets: SANITY_API_READ_TOKEN, PREVIEW_HUB_SECRET
}
```

**Keep the hub private.** It reads drafts with your Sanity token, so it must only be reachable through the site's service binding. In its `wrangler.jsonc` set `"workers_dev": false` and `"preview_urls": false`, and give it no routes. Then add a shared secret as a second lock: `wrangler secret put PREVIEW_HUB_SECRET` on the hub, and the same value on the site as `hubSecret: () => env.PREVIEW_HUB_SECRET`. With the secret set, the hub answers `401` to any request without it.

**Deploys.** By default Cloudflare lets a running Durable Object keep its old code for up to five minutes (`max_delay`, 300 s) after a deploy. Set `"durable_objects": {"code_update_strategy": {"mode": "immediate"}}` in the hub's `wrangler.jsonc` so the hub restarts on the new code at once (tabs reconnect and refresh). Either way the hub closes each socket after 15 to 20 minutes, and tabs reconnect from where they were.

The hub keeps a local copy of your dataset for instant updates. Large document types that preview pages rarely read can stay out of it, set as Worker vars (comma-separated):

| Var                                 | Default                                                     | Effect                                                                                                                                                  |
| ----------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PREVIEW_HUB_ON_DEMAND_TYPES`       | `product,productVariant,sanity.imageAsset,sanity.fileAsset` | Not bulk-loaded; a document is fetched only when a held result references it (an `asset->` dereference, a product a page shows). `""` loads every type. |
| `PREVIEW_HUB_LISTEN_EXCLUDED_TYPES` | `productVariant`                                            | Left out of the `/listen` stream (so also on demand). For types no preview reads. `""` listens to all.                                                  |
| `PREVIEW_HUB_PERSIST`               | on                                                          | Save the local copy to Durable Object storage so the hub restarts warm (below). `"off"` keeps it in memory only.                                        |
| `PREVIEW_HUB_MIRROR_MAX_BYTES`      | `16000000`                                                  | Above this much mirrored JSON the hub stops holding a local copy and runs refetch-only (below). `"0"` is no limit.                                      |

Setting `PREVIEW_HUB_ON_DEMAND_TYPES` replaces the default list, so keep the default types in it unless you mean to load them.

**Refetch-only.** When the bulk load goes over `PREVIEW_HUB_MIRROR_MAX_BYTES`, the hub keeps working without its copy: every change is refetched from Sanity, so updates take about a second, **unsaved edits show only once the Studio saves them**, and nothing is saved for restarts. It says so: an error in the hub's logs (`wrangler tail`), `refetchOnly: true` and the size reached in `/api/preview/hub/stats`, and a warning in the browser console of every preview tab. To fix it, find the types that take the room (`count(*[_type == $type])`, or an export's sizes per type) and add those preview pages don't scan to `PREVIEW_HUB_ON_DEMAND_TYPES`. Asset documents (`sanity.imageAsset`, which carries each image's metadata, palette and blurhash) are the usual culprit, and are on demand by default.

**Raising the limit** trades memory for it. A Durable Object's isolate has 128 MB, shared with any other instance in it (each perspective in use, such as a release, is its own instance with its own copy), and parsed documents take several times their JSON size, plus the indexes, held results and unsaved edits. 16 MB of JSON leaves that room. Raise it in small steps and watch the hub's memory errors in its logs: a hub that runs out of memory is restarted by Cloudflare (tabs reconnect and refresh everything), and with persistence on, it loads the same oversized copy again. Prefer making types on demand.

```jsonc
// wrangler.jsonc
"vars": {"PREVIEW_HUB_ON_DEMAND_TYPES": "formSubmission", "PREVIEW_HUB_LISTEN_EXCLUDED_TYPES": "formSubmission"}
```

#### Restarts: the saved copy

Cloudflare stops an idle hub after a minute or two without requests, and restarts it on every deploy. Without a saved copy, each restart downloads every mirrored document from Sanity again before edits can take the fast path. So the hub saves its documents to its Durable Object's storage. A new instance reads them back, asks Sanity for every document's `_rev` (one small query), and fetches only those that changed, were added or were deleted. In our test with 10,000 documents (12 MB), a restart downloads 0.3 MB instead of 12 MB, and the copy is ready in about a quarter of the time.

**What is guaranteed.** Only documents are saved, never query results:

- A page's first read after a restart still comes from Sanity, so it is never stale.
- A saved document is used only after its `_rev` matched Sanity's. Anything that differs is refetched or dropped first; until then the hub works as on a cold start.
- A second `_rev` check runs a few seconds after `/listen` connects, to catch a write that landed between the first check and the stream.
- The Live Content API refetch still has the final word on every result, as before.
- Tabs connected before the restart get a `reset` and refresh everything, as before.

**Upgrading an existing hub.**

- **SQLite-backed class (`new_sqlite_classes`, as in step 7):** nothing to do, and no new migration.
- **Key-value-backed class (`new_classes`):** it works as is, with documents over 128 KiB left unsaved (fetched on each restart instead). Cloudflare can't convert an existing class to SQLite, so moving to SQLite means a new class name: a new `new_sqlite_classes` migration and `class_name`, plus a `deleted_classes` entry for the old one. Nothing is lost, since the hub only holds a copy.
- **Hub instances are now named by perspective alone** (`drafts`, `rABC,drafts`) rather than per deployed version, so a deploy finds the save. Use `code_update_strategy: immediate` (above) so a deploy restarts the hub on the new code at once. With `PREVIEW_HUB_PERSIST` set to `"off"`, instances are named per version, as before.

**Cost.** Storage writes are billed. On a SQLite-backed class (Workers Paid, December 2026):

| What                                   | Rows written                                                  |
| -------------------------------------- | ------------------------------------------------------------- |
| First save, or a save that was dropped | One per document, plus two (meta, cleanup alarm)              |
| Changes, written every 2 s             | One per changed document, however often it changed in between |
| Each restart                           | One for the cleanup alarm, plus one per changed document      |

Paid plans include 50 million rows written a month, then $1.00 per million. Reads (one row per saved document on each restart) cost $0.001 per million after 25 billion. Storage costs $0.20 per GB-month after 5 GB. On the Free plan the limit is 100,000 rows written a day. Check these against [Cloudflare's pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) for your plan. A key-value-backed class is billed per 4 KB written instead.

A save is deleted when:

- the copy goes over `PREVIEW_HUB_MIRROR_MAX_BYTES` (refetch-only);
- the dataset, project, API version or type lists change;
- the saved format changes in a later release;
- no instance has started from it for 7 days (a Durable Object alarm).

For a small dataset there is little to gain: a restart where something changed costs one extra round trip (the `_rev` list, then the changes) compared with downloading everything. Set `"PREVIEW_HUB_PERSIST": "off"` if you'd rather not store anything.

`/api/preview/hub/stats` shows the restart under `persistence`:

- `restored`: whether this instance started from a save;
- `lastSync`: what the catch-up found (`stored`, `changed`, `removed`, `fetched`, `ms`);
- `restoreMs`: time to read the save;
- `rowsRead` and `rowsWritten`: storage use by this instance;
- `status`: `failed` means storage errors, and the hub carries on from memory.

`startup` shows `firstResultMs` and `mirrorReadyMs` since the instance started.

## Quick Start (Next.js App Router × Sanity × Cloudflare)

For `next-sanity` sites on Cloudflare Workers through OpenNext.

**How live preview works.** Nothing new to learn: Server Components fetch, as always. In draft mode, Next skips every cache, so each render reads fresh data. The site reads it through the preview hub, which keeps each result in memory with the Studio's unsaved edits applied. The tab follows the hub over a WebSocket and calls `router.refresh()` when a result the page read changes. Then the Server Components run again and read the new result. There's no client-side data and no `revalidateTag`: the cache is for published visitors, and draft requests never touch it.

### 1. Sanity Studio (`sanity.config.ts`)

The same `visualEditor({...})` as above, with `previewMode.enable` set to your draft-mode route (e.g. `/api/draft-mode/enable`, step 3).

### 2. Server config (`lib/visual-editor.ts`)

```ts
import {getCloudflareContext} from '@opennextjs/cloudflare'
import {createNextVisualEditor} from 'sanity-plugin-visual-editor/next'
import {kvStore} from 'sanity-plugin-visual-editor/server'

const env = () => getCloudflareContext().env

export const visualEditor = createNextVisualEditor({
  client: client.withConfig({token}),
  brand: {title: 'My Store'},
  // visualEditorTool: 'editor', // only if `visualEditor({name: 'editor'})` renamed the tool
  pageDocuments: MAIN_DOCUMENTS, // the Studio's `resolve.mainDocuments`
  links: {store: () => kvStore(env().PREVIEW_LINKS)},
  // Any long random string. Signs live tickets, live edits and the editor session.
  secret: () => process.env.VISUAL_EDITOR_SECRET ?? '',
  hub: () => env().PREVIEW_HUB,
  hubSecret: () => env().PREVIEW_HUB_SECRET,
})
```

### 3. Routes

```ts
// app/%5F_visual-editor/[action]/route.ts  (`%5F` escapes Next's `_private` folders)
export const {GET, POST} = visualEditor.handlers
// app/%5F_visual-editor/open/[code]/route.ts
export const GET = visualEditor.openLink
// app/%5F_visual-editor/page.tsx: the data carries the server config, so no options are needed
export default async function Page() {
  return <PreviewBarFrame data={await visualEditor.loadBar()} />
}
// app/p/[code]/page.tsx (+ not-found.tsx rendering <PreviewLinkErrorFrame expired />)
export default async function Page({params}) {
  await visualEditor.checkLink((await params).code)
  return <PreviewLinkErrorFrame brand={brand} expired={false} />
}
// app/api/preview/[...path]/route.ts: the hub's long poll, stats and the Studio's live edits
export const {GET, POST} = visualEditor.routes
// app/api/draft-mode/enable/route.ts: in place of next-sanity's `defineEnableDraftMode`
export const GET = visualEditor.enableDraftMode
```

Use `visualEditor.enableDraftMode` for the draft-mode route. Next's draft-mode cookie is the same for everyone, so it can't tell an editor from someone who opened a short link. `enableDraftMode` checks the Studio's preview secret as `next-sanity` does, then marks the session as an editor's with a signed cookie, and only such a session can mint short links.

### 4. Reads: through the hub in draft mode

Wrap the fetch helper your Server Components already use:

```ts
export async function fetchSanity(options) {
  if (options.perspective !== 'published') {
    const hub = await visualEditor.hub() // null outside draft mode or without a hub
    if (hub) return {data: await hub.query(options.query, (await options.params) ?? {})}
  }
  return sanityFetch(options)
}
```

If the hub fails or times out, `hub.query` reads Sanity directly in the same perspective, so a preview page still renders (a little behind unsaved edits).

### 5. Root layout

```tsx
import {PreviewBarHost} from 'sanity-plugin-visual-editor/next/client'

const isDraft = (await draftMode()).isEnabled
const live = isDraft ? await visualEditor.live() : null // a signed ticket for this page's hub

{
  isDraft && <PreviewBarHost live={live} />
}
{
  isDraft && !live && <SanityLive includeDrafts />
}
{
  /* no hub: refresh after each save */
}
```

### 6. Worker entry (`worker.ts`, `main` in `wrangler.jsonc`)

A Next route handler can't answer a WebSocket upgrade, so the two socket routes are answered ahead of Next:

```ts
import {createPreviewRoutes} from 'sanity-plugin-visual-editor/server'
// @ts-ignore generated by `opennextjs-cloudflare build`
import {default as handler} from './.open-next/worker.js'
// @ts-ignore
export {DOQueueHandler, DOShardedTagCache, BucketCachePurge} from './.open-next/worker.js'

export default {
  async fetch(request, env, ctx) {
    if (env.VISUAL_EDITOR_SECRET && env.PREVIEW_HUB) {
      const routes = createPreviewRoutes({
        secret: env.VISUAL_EDITOR_SECRET,
        hub: () => env.PREVIEW_HUB,
        hubSecret: env.PREVIEW_HUB_SECRET,
      })
      const upgrade = await routes.upgrade(request)
      if (upgrade) return upgrade
    }
    return handler.fetch(request, env, ctx)
  },
}
```

### 7. The hub Worker and bindings

Deploy the hub Worker from step 7 of the SvelteKit guide (`export {PreviewHub, default} from 'sanity-plugin-visual-editor/cloudflare'`, with a `PREVIEW_HUB` Durable Object binding, a `CF_VERSION_METADATA` version-metadata binding, `SANITY_PROJECT_ID`, `SANITY_DATASET`, `SANITY_API_VERSION` vars and a `SANITY_API_READ_TOKEN` secret). Deploy it **before** the site: the site binds it as a service (`"services": [{"binding": "PREVIEW_HUB", "service": "<hub worker>"}]`), and add the `VISUAL_EDITOR_SECRET` secret to the site.

For `next dev`, call `initOpenNextCloudflareForDev({configPath: './wrangler.dev.jsonc'})` in `next.config.ts` with a config holding the same service binding, and run the hub with `wrangler dev` alongside. `next dev` can't upgrade WebSockets, so tabs long-poll (`/api/preview/events`) and the Studio sends edits as POSTs. Both fall back automatically.

The bar and the Studio search inside it load only in the browser: Next's server build gets a stub in their place (the package's `browser` import condition), so they add nothing to the site Worker. The example's Worker uploads about 1.25 MiB gzipped, within the Workers Free plan's 3 MiB.

## Quick Start (TanStack Start × Sanity × Cloudflare)

TanStack Start has no preview mode of its own, so it needs no adapter: the framework-neutral `createVisualEditorHandler` is the whole server. Its `fetch` answers every Visual Editor route ahead of the app, and `preview(request)` gives loaders the client to read with. Preview mode is the plugin's own signed cookies: an editor session, set when the Studio turns preview on, and the link session a short link leaves. Only an editor session can mint short links.

### 1. Sanity Studio

The same `visualEditor({...})` as above, with `previewMode: {enable: '/api/preview-mode/enable'}`.

### 2. Server config (`src/lib/visual-editor.server.ts`)

```ts
import {env} from 'cloudflare:workers'
import {createVisualEditorHandler, kvStore} from 'sanity-plugin-visual-editor/server'

export const visualEditor = createVisualEditorHandler({
  client: serverClient, // a server Sanity client with a read token
  // Signs the editor and link sessions (the preview cookies) and live edits: any long random
  // string. Without it, preview can't turn on.
  secret: () => env.VISUAL_EDITOR_SECRET,
  brand: {title: 'My Store'},
  pageDocuments: MAIN_DOCUMENTS,
  search: {routes, types},
  links: {store: () => kvStore(env.PREVIEW_LINKS)},
  hub: () => env.PREVIEW_HUB,
  hubSecret: () => env.PREVIEW_HUB_SECRET,
  // previewModePath: '/api/preview-mode', // `<path>/enable` for the Studio, `<path>/disable`
})
```

### 3. Server entry (`src/server.ts`, `main` in `wrangler.jsonc`)

```ts
import handler, {createServerEntry} from '@tanstack/react-start/server-entry'
import {visualEditor} from './lib/visual-editor.server'

export default createServerEntry({
  async fetch(request, opts) {
    const handled = await visualEditor.fetch(request)
    if (handled) return handled
    // Pages rendered in preview carry drafts: `finalize` marks them `private, no-store`.
    return visualEditor.finalize(request, await handler.fetch(request, opts))
  },
})
```

Set `"main": "src/server.ts"` in `wrangler.jsonc`: the Cloudflare Vite plugin builds the Worker from `main`. Answering ahead of Start also lets the preview hub's WebSocket upgrades through.

### 4. Loaders: server functions

```ts
import {createServerFn} from '@tanstack/react-start'
import {getRequest} from '@tanstack/react-start/server'

export const getPreview = createServerFn().handler(async () => ({
  preview: (await visualEditor.preview(getRequest())).previewEnabled,
}))

export const getPreviewBar = createServerFn().handler(async () => {
  const data = await visualEditor.loadBar(getRequest()) // carries the server config
  if (!data) throw notFound()
  return data
})

export const getHomepage = createServerFn().handler(async () => {
  // In preview: drafts in the bar's perspective, through the hub (unsaved Studio edits included).
  const {previewEnabled, client, hub} = await visualEditor.preview(getRequest())
  const data = hub ? await hub.query(QUERY) : await client.fetch(QUERY)
  return {data, preview: previewEnabled}
})

// In the route: the router's signal, so a dropped reload stops waiting for its answer.
// loader: ({abortController}) => getHomepage({signal: abortController.signal}),
```

A loader that reads several queries should start them together (`Promise.all`): the hub client sends reads made in the same moment as one request to the hub.

### 5. Root layout (`src/routes/__root.tsx`)

```tsx
import {VisualEditorHost} from 'sanity-plugin-visual-editor/react'

// Route: `loader: () => getPreview()`
function RootLayout() {
  const {preview} = Route.useLoaderData()
  const router = useRouter()
  const path = useLocation({select: (location) => location.pathname + location.searchStr})
  return (
    <>
      <Outlet />
      <VisualEditorHost
        enabled={preview}
        position="top"
        // `sync`: resolves once the loaders have rerun and their data is on the page.
        refresh={() => router.invalidate({sync: true})}
        navigate={(href) => router.navigate({href})}
        path={path}
      />
    </>
  )
}
```

**Why `invalidate({sync: true})`.** Live edits refresh one at a time: while a refresh runs, further changes wait, and one more refresh then picks them all up. For that the host needs to know when a refresh is done. Plain `router.invalidate()` resolves as soon as it has marked the routes stale, and routes that already have data reload in the background, so the host would start the next refresh at once. While an editor types, each new reload then makes the router drop the one before it: the page shows no keystroke until typing stops, and every dropped reload still runs on the server. With `sync: true` the promise resolves once the reloaded data is in.

Pass the loader's `abortController.signal` to the server function (`getPage({data, signal})`, as in step 4), so a reload the router drops (the editor navigated away) stops waiting for its answer.

Give the site's layout route an `errorComponent`, so a failing page renders under the root layout and the bar stays up.

### 6. Preview bar page (`src/routes/[__visual-editor].tsx`)

```tsx
import {PreviewBarFrame} from 'sanity-plugin-visual-editor/react'

export const Route = createFileRoute('/__visual-editor')({
  loader: () => getPreviewBar(),
  component: () => <PreviewBarFrame data={Route.useLoaderData()} />,
})
```

The brackets keep the leading underscores in the path. Keep site chrome out of this route (the example puts it in a pathless `_site` layout). `PreviewBarFrame` loads the bar only in the browser: server builds get a stub in its place (the package's `workerd`/`worker`/`node` import conditions), so the bar and the Studio add nothing to the Worker. The example's Worker uploads about 325 KiB gzipped.

Deploy the hub Worker from step 7 of the SvelteKit guide and bind it as `PREVIEW_HUB`, as for Next.js.

## Quick Start (React Router × Sanity × Cloudflare)

For React Router v7 in framework mode on Cloudflare Workers (`@cloudflare/vite-plugin`). React Router has no preview mode of its own either, so the adapter is `createVisualEditorHandler` (as in the TanStack Start guide) in React Router's shapes: `preview` and `loadBar` take a loader's arguments, and `loadBar` throws a 404 outside preview.

**How live preview works.** Loaders fetch, as always. In preview they read through the preview hub, which keeps each result in memory with the Studio's unsaved edits applied. The tab follows the hub over a WebSocket and revalidates the page's loaders when a result they read changes.

### 1. Sanity Studio

The same `visualEditor({...})` as above, with `previewMode: {enable: '/api/preview-mode/enable'}`.

### 2. Server config (`app/lib/visual-editor.server.ts`)

```ts
import {env} from 'cloudflare:workers'
import {createReactRouterVisualEditor} from 'sanity-plugin-visual-editor/react-router'
import {kvStore} from 'sanity-plugin-visual-editor/server'

export const visualEditor = createReactRouterVisualEditor({
  client: client.withConfig({token}), // a server Sanity client with a read token
  publishedClient: () => client, // outside preview: published, from the CDN
  brand: {title: 'My Store'},
  // visualEditorTool: 'editor', // only if `visualEditor({name: 'editor'})` renamed the tool
  pageDocuments: MAIN_DOCUMENTS, // the Studio's `resolve.mainDocuments`
  search: {routes, types},
  links: {store: () => kvStore(env.PREVIEW_LINKS)},
  // Any long random string. Signs the editor and link sessions (the preview cookies) and live edits.
  secret: () => env.VISUAL_EDITOR_SECRET,
  hub: () => env.PREVIEW_HUB,
  hubSecret: () => env.PREVIEW_HUB_SECRET,
})
```

### 3. Worker entry (`workers/app.ts`, `main` in `wrangler.jsonc`)

```ts
import {createRequestHandler} from 'react-router'
import {visualEditor} from '../app/lib/visual-editor.server'

const requestHandler = createRequestHandler(
  () => import('virtual:react-router/server-build'),
  import.meta.env.MODE,
)

export default {
  async fetch(request, env, ctx) {
    const handled = await visualEditor.fetch(request)
    if (handled) return handled
    // Pages rendered in preview carry drafts: `finalize` marks them `private, no-store`.
    return visualEditor.finalize(request, await requestHandler(request, {cloudflare: {env, ctx}}))
  },
} satisfies ExportedHandler<Env>
```

Every Visual Editor route is answered ahead of React Router, so the hub's WebSocket `101`s come straight from the Worker, never through React Router's handler.

### 4. Reads in loaders

```ts
export async function fetchSanity<T>(args: {request: Request}, query: string, params = {}) {
  const {client, hub} = await visualEditor.preview(args)
  return hub ? hub.query<T>(query, params) : client.fetch<T>(query, params)
}
```

In preview, `client` reads drafts in the bar's perspective and `hub` (when there is one) adds the Studio's unsaved edits; if the hub fails or times out, `hub.query` reads `client` instead.

### 5. Root route (`app/root.tsx`)

```tsx
import {VisualEditor} from 'sanity-plugin-visual-editor/react-router/client'

export async function loader(args: Route.LoaderArgs) {
  return {preview: (await visualEditor.preview(args)).previewEnabled}
}

export function Layout({children}: {children: ReactNode}) {
  const preview = useRouteLoaderData<typeof loader>('root')?.preview ?? false
  return (
    <html lang="en">
      <head>{/* <Meta />, <Links />… */}</head>
      <body>
        {children}
        <VisualEditor enabled={preview} position="top" />
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  )
}
```

`<VisualEditor>` is `/react`'s `VisualEditorHost` wired to React Router: it revalidates the loaders on a perspective switch, an exit and every live change, and navigates with the router. In `Layout`, it stays on error pages too.

### 6. Preview bar route (`app/routes/visual-editor.tsx`, at `__visual-editor` in `app/routes.ts`)

```tsx
import {PreviewBarFrame} from 'sanity-plugin-visual-editor/react-router/client'

export const loader = visualEditor.loadBar // a 404 outside preview
export default function VisualEditorBar({loaderData}: Route.ComponentProps) {
  return <PreviewBarFrame data={loaderData} />
}
```

`PreviewBarFrame` is `/react`'s: the server build gets a stub in place of the bar, so the bar and the Studio behind it add nothing to the site Worker (about 290 KiB gzipped in the example).

### 7. The hub Worker and bindings

Deploy the hub Worker from step 7 of the SvelteKit guide and bind it as `PREVIEW_HUB`, next to the `PREVIEW_LINKS` KV namespace. Add the `SANITY_API_READ_TOKEN` and `VISUAL_EDITOR_SECRET` secrets to the site.

## Sites in several languages

With one page per language (`/about`, `/fr/a-propos`), pass `localization` to the server config and the bar gets a market picker beside the page picker, as in Shopify's theme editor. The picker is a pill like the perspective switcher, showing the page's market as its country's flag and code (`🇫🇷 FR`). Beside it, plain and muted, is the page's language (translate icon and `FR`). Picking a market opens the current page in its language. Flags are emoji, so nothing is loaded for them. A market's country is its `country`, or else the country of its flag `icon` (`🇫🇷` → `FR`). A market with neither shows 🌐 and its language code. With more than three markets, the picker gets a search field, like the perspective switcher's, that finds a market by its country's name or code or its language's. It works the same on every framework: the option is the server's, and the bar reads it from the bar's data (the Visual Editor tool's bar asks `<basePath>/language`).

On a phone (a bar under 540px) the site's bar has one market pill, the flag and the page's language (`🇺🇸 EN`), in place of the picker, the language label, Share and "…". It opens a dialog with the market, sharing, Hide bar and Exit preview. The perspective stays in the bar. The Visual Editor tool's bar uses the same pill with its dropdown, and "Go to page" moves into its "…" menu.

`localization` is optional. A site without it, or with fewer than two languages, gets no market or language controls at any width; on a phone, "…" opens the same dialog without the market.

In the Visual Editor tool, the document pane beside the page leaves out the document header's language filter (`sanity-plugin-markets`' market picker, or any other plugin's) while the bar shows the market picker: the bar's picker switches the page and the pane together. The Structure tool and other tools keep it.

```ts
import {marketsLocalization} from 'sanity-plugin-markets/core'

export const visualEditor = createSvelteKitVisualEditor({
  // ...
  pageDocuments: MAIN_DOCUMENTS,
  search: {routes, types},
  localization: marketsLocalization(MARKETS),
  // or by hand:
  // localization: {
  //   defaultLanguage: 'en',
  //   languages: [{id: 'en', title: 'English'}, {id: 'fr', title: 'Français', icon: '🇫🇷'}],
  //   group: 'coalesce(i18n.source._ref, _id)',
  // },
})
```

| Option            | Type                              | Description                                                                                                                                          |
| ----------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `defaultLanguage` | `string`                          | The language served without a prefix.                                                                                                                |
| `languages`       | `{id, title?, icon?, country?}[]` | Every language, as a market in the picker's order. `icon` is an emoji, such as a flag; `country` an ISO 3166 code (`FR`). Fewer than two: no picker. |
| `prefix`          | `(language) => string`            | A language's path prefix. Default `/<language>`.                                                                                                     |
| `field`           | `string`                          | The field that holds a document's language. Default `language`.                                                                                      |
| `group`           | `string` (GROQ expression)        | The same for a document and its translations. With it, the menu opens the translation at its own URL.                                                |

How the menu finds the page in another language: the page's document (`pageDocuments`), its translation (`group`), and that document's URL (the `search.types` entry for its type, as the bar's search links to it), so `/about` opens `/fr/a-propos`. When any of those is missing, it opens the same path under the language's prefix (`/fr/about`). The page's language is read from its path's prefix.

## Other frameworks

The server is framework-neutral: web `Request` in, web `Response` out. The SvelteKit and Next.js entries are thin adapters over it, and every adapter is held to the same conformance tests.

A framework without a preview mode of its own (TanStack Start, React Router, Hono, a plain Worker) uses `createVisualEditorHandler` as in the TanStack Start and React Router guides: call its `fetch` ahead of the app, read with `preview(request)` in loaders, and render the bar page and host with `sanity-plugin-visual-editor/react` (React) or `mountPreviewBar` from `/bar` and `connectVisualEditor` from `/host`.

A framework that has its own preview cookie writes a small adapter instead. It supplies three things: the request's preview state, and how to turn preview on (for a short link) and off.

```ts
import {
  createVisualEditor,
  createPreviewRoutes,
  type VisualEditorAdapter,
} from 'sanity-plugin-visual-editor/server'

const editor = createVisualEditor({brand: {title: 'My Store'}, links: {store}})
const routes = createPreviewRoutes({secret, hub: () => env.PREVIEW_HUB, client})

const adapter: VisualEditorAdapter = {
  context: (request) => ({
    request,
    client, // a server Sanity client with a read token
    previewEnabled: isPreview(request), // your framework's preview cookie
    perspective: parsePerspective(readCookie(request, PERSPECTIVE_COOKIE)),
    // `editor: false` unless the request proves an editor (see the Security notes)
  }),
  enablePreview: (headers, request, link) => headers.append('set-cookie', previewCookie(link)),
  disablePreview: (headers) => headers.append('set-cookie', clearPreviewCookie()),
}

export async function fetch(request: Request) {
  return (
    (await editor.handleLink(request, adapter)) ?? // /p/<code>
    (await editor.handle(request, adapter)) ?? // /__visual-editor/*
    (await routes.handle(request)) ?? // /api/preview/*
    app.fetch(request)
  )
}
```

The bar's page renders `mountPreviewBar(element, await editor.loadBar(context))` from `sanity-plugin-visual-editor/bar`, and the site calls `connectVisualEditor` from `/host`, as in the SvelteKit guide.

## Security notes

- **Secrets.** `signingSecret` (SvelteKit) and `secret` (Next.js, `createVisualEditorHandler`, React Router) sign short-link sessions, live tickets and live edits. Use a long random string and keep it out of the client bundle.
- **`createVisualEditorHandler`** (TanStack Start, React Router) has no shared preview cookie: preview is an editor session, signed with `secret` and set only after `validatePreviewUrl` checks the Studio's preview secret, or a link session. Rotating `secret` ends every session.
- **Short links** never carry a secret. A session opened from one (a guest) can preview until the link expires, can't mint links of its own, and stays in the perspective the link was shared in: the bar shows it as a badge, `/perspective` answers `403`, and the bar's data names only the release the guest is looking at, not the rest of the release list.
- **Next.js draft mode** is one cookie whose value is fixed per build, so a link's recipient who copies it by hand keeps draft mode until the next deploy. Redeploy to revoke.
- **State-changing endpoints** accept same-origin requests only (the `Origin` header must name the site's host).

## Subpath Exports

| Subpath                                             | Purpose                                                                                                             |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `sanity-plugin-visual-editor`                       | Core helpers (`sanityAttr`, `createSanityAttr`, `STUDIO_PREVIEW_PARAM`, protocol & path utilities)                  |
| `sanity-plugin-visual-editor/studio`                | Sanity Studio plugin (`visualEditor`, `liveEditPlugin`, `defineLocations`, `defineDocuments`)                       |
| `sanity-plugin-visual-editor/sveltekit`             | SvelteKit factory & hook (`createSvelteKitVisualEditor`, `handleVisualEditor`)                                      |
| `sanity-plugin-visual-editor/server`                | Framework-neutral server: `createVisualEditorHandler`, `createVisualEditor`, `createPreviewRoutes`, `kvStore`       |
| `sanity-plugin-visual-editor/host`                  | Storefront host, click-to-edit overlays, & realtime subscriber (`connectVisualEditor`, `subscribePreviewEvents`)    |
| `sanity-plugin-visual-editor/bar`                   | React + `@sanity/ui` bar UI (`mountPreviewBar`)                                                                     |
| `sanity-plugin-visual-editor/cloudflare`            | Cloudflare Durable Object `PreviewHub` + Worker fetch handler                                                       |
| `sanity-plugin-visual-editor/next` & `/next/client` | Next.js App Router adapter                                                                                          |
| `sanity-plugin-visual-editor/react`                 | React components for any router: `VisualEditorHost`, `PreviewBarFrame` (TanStack Start)                             |
| `sanity-plugin-visual-editor/react-router`          | React Router (v7, framework mode) adapter on `createVisualEditorHandler`; `/react-router/client` for its components |

## Verification

After setup or upgrades, follow [TESTING.md](./TESTING.md) (designed for both humans and AI agents) to verify `/p/<code>` links, Visual Editor, click-to-edit overlays, keystroke live edits, Preview Hub stats, and Cloudflare WebSocket `101` upgrades end-to-end.

### Browser tests (this repository)

`e2e/` runs one Playwright suite against every example app (`examples/sveltekit`, `examples/next`, `examples/react-router`, `examples/tanstack-start`): entering preview from the Studio's preview URL, switching perspective, minting and opening `/p/<code>` links (and a link's recipient seeing the perspective badge and no share menu, and getting `403` on sharing and on switching perspective), exiting preview, what published visitors get, and screenshots of the bar. The examples' dev servers talk to a local mock of the Sanity API (`e2e/mock-sanity/`, fixed documents in `e2e/fixtures/`), so the suite needs no project, token or network. CI runs it per example (the `e2e` job).

```bash
# at the repository root: build the library, then install an example and the suite
npm ci && npm run build
(cd examples/sveltekit && npm ci)    # and/or any other example
cd e2e && npm ci && npx playwright install chromium

npm test                             # every example; it starts the dev servers and the mock
E2E_TARGETS=next npm test            # one example
```

Move an example's `.dev.vars` aside first: Wrangler prefers it to the suite's settings. Ports 4310–4314 must be free.

Screenshot baselines live in `e2e/tests/__screenshots__/`. The bar's perspective switcher and action buttons share one baseline across every example (they must render the same pixels on every framework). The whole strip and the window with a menu open have one baseline per placement (`-top`, `-bottom`), shared by the examples that place the bar alike: they must configure it alike too (search on for every top bar today).

The committed baselines are the ones CI renders (Chromium on `ubuntu-latest`): text antialiasing differs between machines, even between Linux ones, so baselines rendered elsewhere fail in CI by a few pixels. When a screenshot fails, the job uploads `e2e-baselines-<example>`, every screenshot as that runner rendered it. For a deliberate visual change, push it, download those artifacts, check the images, and copy them into `e2e/tests/__screenshots__/` (a shared baseline must come out the same in every example's artifact). Locally, `npm run test:update` rewrites the baselines from your machine's rendering, which is useful for reviewing a change but not for committing.

### First-edit benchmark

`e2e/bench/first-edit.ts` measures how long an unsaved Studio edit takes to show on the preview page: the first keystrokes after the hub starts (`cold`), after it restarts while a page is open (`evicted`), after the Studio's edit socket has closed (`idle`), and on a warm hub (`warm`), each broken down by stage (Studio send, hub publish, tab receive, the framework's refresh, the DOM). It runs the example's production build under `wrangler dev` (real WebSockets), the hub from this checkout (`e2e/bench/hub/`), the Studio's own live-edit transport, and the mock Sanity API with Sanity's timings (`/listen` ~50 ms and the Live Content API ~1 s after a save, a query round trip, 3,000 filler documents for the mirror to load). It needs port 4310 (the mock), the example's port from `e2e/targets.ts` and 8799 (the hub).

```bash
# after the steps above (the root's npm ci and build, the example's npm ci, the suite's)
cd e2e && node bench/first-edit.ts --target next --runs 5    # or sveltekit, react-router, tanstack-start
node bench/first-edit.ts --target sveltekit --assert           # fail if a first edit is slow
```

The `typing` scenario is sustained typing on a warm hub (`--typing-keys`, default 20 keystrokes, `--typing-interval` ms apart, default 100). It reports when each keystroke showed, how long the page took to settle after the last one, how many refresh requests the tab made and how many ran at once. Locally everything answers in a few milliseconds, so nothing queues; `--rtt` and `--hub-rtt` add the round trips a deployment has (the browser to the site, and each of the site's reads from the hub's Durable Object, which is often in another location):

```bash
node bench/first-edit.ts --target tanstack-start --scenarios typing,warm --runs 3 --rtt 60 --hub-rtt 200
```

It runs every example (`sveltekit`, `next`, `react-router`, `tanstack-start`). It is not part of CI: each run builds the example and restarts the hub per scenario (a few minutes). `--assert` fails when a first edit's median is over three times the warm median plus 500 ms.

To add an example to the suite, add its entry to `e2e/targets.ts` (dev server command, port, environment, its preview route, cookies and bar placement) and a line to the `e2e` job's matrix in `.github/workflows/ci.yml`.

## License

MIT
