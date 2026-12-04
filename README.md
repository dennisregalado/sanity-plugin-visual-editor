# sanity-plugin-visual-editor

Visual Editor, preview bar, click-to-edit overlays, short preview links, and Cloudflare realtime live edits for **Sanity + SvelteKit**, Next.js, and React Router / Hydrogen.

## What you get

- **Studio Visual Editor (`sanity-plugin-visual-editor/studio`)**: Replaces Presentation with a unified toolbar, desktop/tablet/mobile viewport switcher, document pane, `defineLocations` / `defineDocuments`, and automatic keystroke-level **live edits** (including Portable Text).
- **One-stop server handler (`sanity-plugin-visual-editor/sveltekit`)**: One `createSvelteKitVisualEditor(config)` + `visualEditor.handle` in `hooks.server.ts` handles perspective cookies, `?studio-preview` bypass, `/__visual-editor/*` endpoints, `/p/<code>` short preview links (with customizable error HTML), `/api/preview/*` live-edit sessions, and Cloudflare WebSocket `101` upgrades.
- **One-call storefront client (`sanity-plugin-visual-editor/host`)**: `connectVisualEditor(...)` mounts the preview bar or Visual Editor click-to-edit overlay and subscribes to realtime hub invalidations.
- **Zero-dependency annotations (`sanity-plugin-visual-editor`)**: `sanityAttr(doc, path, { enabled })` and `createSanityAttr(doc, { enabled })` emit `data-sanity` attributes for click-to-edit overlays.
- **Cloudflare Realtime Hub (`sanity-plugin-visual-editor/cloudflare`)**: Drop-in `PreviewHub` Durable Object + Worker entry for sub-second draft updates across all tabs.

## Install

```bash
bun add sanity-plugin-visual-editor
```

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

### 2. Server Config (`src/lib/server/visual-editor.ts`)

```ts
import {env} from 'cloudflare:workers'
import {SANITY_PREVIEW_SECRET} from '$app/env/private'
import {serverClient} from '$sanity/client.server'
import type {PreviewHubFetcher} from 'sanity-plugin-visual-editor/server'
import {createSvelteKitVisualEditor} from 'sanity-plugin-visual-editor/sveltekit'

export const visualEditor = createSvelteKitVisualEditor({
  secret: () => SANITY_PREVIEW_SECRET,
  client: serverClient,
  brand: {title: 'My Store'},
  studioPath: '/studio',
  // visualEditorTool: 'editor', // only if `visualEditor({name: 'editor'})` renamed the tool
  pageDocuments: MAIN_DOCUMENTS,
  search: {routes, types},
  links: true, // kept by the hub (its PREVIEW_LINKS KV namespace)
  hub: () => env.PREVIEW_HUB as PreviewHubFetcher | undefined,
  // Optional: customize expired / unavailable `/p/<code>` HTML screens
  // renderLinkError: ({expired, brand}) => `<html>...</html>`,
})
```

### 3. Server Hook (`src/hooks.server.ts`)

```ts
import {sequence} from '@sveltejs/kit/hooks'
import {visualEditor} from '$lib/server/visual-editor'

export const handle = sequence(handleSanity, visualEditor.handle)
```

### 4. Preview Bar Page (`src/routes/__visual-editor/`)

The bar's own page, which the storefront frames over itself in draft mode. Its data carries the server config (Studio path, Visual Editor tool, releases, …), so the component needs no props.

```ts
// src/routes/__visual-editor/+page.server.ts
import {visualEditor} from '$lib/server/visual-editor'

export const load = visualEditor.loadBar
```

```svelte
<!-- src/routes/__visual-editor/+page.svelte -->
<script lang="ts">
  import {PreviewBarFrame} from 'sanity-plugin-visual-editor/sveltekit/client'
</script>

<PreviewBarFrame />
```

The frame is transparent, so keep site chrome (headers, footers) out of this route's layout, for example with a route group. To pass the bar's client options (`studioConfig`, …), use `<PreviewBarFrame options={...} />`.

### 5. Storefront Layout (`src/routes/+layout.server.ts`, `+layout.svelte`)

```ts
// src/routes/+layout.server.ts
import {visualEditor} from '$lib/server/visual-editor'

export const load = (event) => ({visualEditor: visualEditor.props(event)})
```

```svelte
<!-- src/routes/+layout.svelte -->
<script lang="ts">
  import {VisualEditor} from 'sanity-plugin-visual-editor/sveltekit/client'

  let {children} = $props()
</script>

<VisualEditor />
{@render children()}
```

`<VisualEditor />` reads `page.data.visualEditor`: whether preview is on, the bar's route, and whether the hub is remote. It mounts the bar only in preview (its code loads from a dynamic import), answers the Studio's Visual Editor inside its frame, reruns `load` functions with `refreshAll()` (`invalidateAll()` on Kit before 2.27) when content changes, and moves with `goto`. Props override the server data: `position="top"`, `live={false}`, `onLiveChange={(change) => ...}`. The components are Svelte 5 source, compiled by your build; they need SvelteKit 2.12 or later (`$app/state`).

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
export {PreviewHub, PreviewHubBinding, default} from 'sanity-plugin-visual-editor/cloudflare'
```

With no `PREVIEW_HUB_SECRET`, the hub trusts every request: give it no public URL and reach it
only through a service binding (`env.PREVIEW_HUB`).

### Sites not on Cloudflare (Oxygen, Vercel, Netlify, Node)

The hub always runs on Cloudflare. Durable Objects hold its caches, upstream Sanity streams and
open sockets. A site hosted elsewhere reaches it over HTTPS:

1. Give the hub worker a public URL (`workers_dev = true` or a route) and a secret:
   `wrangler secret put PREVIEW_HUB_SECRET`. From then on, every request must be signed or carry
   a browser token. Cloudflare sites that also use the hub point their binding at the
   `PreviewHubBinding` entry point, which needs no signature and has no public URL:

   ```jsonc
   // the Cloudflare storefront's wrangler.jsonc
   "services": [{"binding": "PREVIEW_HUB", "service": "preview-hub", "entrypoint": "PreviewHubBinding"}]
   ```

2. On the site, give the same secret to `remotePreviewHub` wherever you would pass the binding:

   ```ts
   import {remotePreviewHub} from 'sanity-plugin-visual-editor/server'

   const hub = remotePreviewHub({url: env.PREVIEW_HUB_URL, secret: env.PREVIEW_HUB_SECRET})
   createSvelteKitVisualEditor({...options, hub: () => hub})
   // or, framework-neutral: const {previewHub, hubFor} = createPreviewHubClient(() => hub)
   ```

Each query and unsaved edit from the site's server is signed: an HMAC over the method, path,
perspective, live-edit flag and body, valid for 60 s. Serverless functions can't hold WebSockets,
so browsers connect to the hub directly. The site's socket route answers a plain `GET` with hub
URLs carrying a 10-minute token for the request's perspective. `subscribePreviewEvents` and the
Studio's live-edit plugin ask for them when the same-origin socket fails to open, so a Cloudflare
site sends no request before its socket. Pass `subscribePreviewEvents(onChange, {direct: true})`
on a remote site to ask first and skip the failed attempt. Where a socket can't open, the browser
long-polls the hub with the same token. A poll through your own function can pass `?timeout=`
(5–25 s) to answer before the function's time limit.

### Short links

Short links live with the hub, so no site needs a KV binding of its own. Bind a KV namespace to
the hub worker as `PREVIEW_LINKS` and pass `links: true` (or `links: {ttlSeconds}`) next to
`hub`; the adapters store links through the same binding or `remotePreviewHub`. Only signed
requests and service bindings reach the hub's `/links/*` routes, never browser tokens, and the
site still checks each link's expiry itself. `links.store` still takes a custom store
(`memoryStore()` for tests, or your own `{get, put}`).

**Upgrading from `kvStore`:** bind the storefront's existing `PREVIEW_LINKS` namespace to the hub
worker instead and replace `links: {store: () => kvStore(env.PREVIEW_LINKS)}` with `links: true`.
Keys are unchanged, so links already shared keep working.

## Hydrogen and React Router

`sanity-plugin-visual-editor/react-router` works for any React Router v7+ app; Hydrogen apps are
React Router apps. React Router has no preview mode of its own, so the adapter keeps one: a
signed, expiring cookie set when the Studio opens `/api/preview-mode/enable` with a valid
preview secret. On Oxygen, the hub is remote (see above).

### 1. Studio

Point Presentation at the adapter's enable route:

```ts
visualEditor({
  previewUrl: {origin: 'https://shop.example', previewMode: {enable: '/api/preview-mode/enable'}},
})
```

### 2. Server (`app/lib/visual-editor.server.ts`)

```ts
import {createClient} from '@sanity/client'
import {
  createReactRouterVisualEditor,
  remotePreviewHub,
} from 'sanity-plugin-visual-editor/react-router'

export function createVisualEditor(env: Env) {
  const hub = remotePreviewHub({url: env.PREVIEW_HUB_URL, secret: env.PREVIEW_HUB_SECRET})
  return createReactRouterVisualEditor({
    secret: env.SANITY_PREVIEW_SECRET, // a long random value; signs the preview cookies
    client: createClient({
      projectId: env.SANITY_PROJECT_ID,
      dataset: env.SANITY_DATASET,
      apiVersion: '2025-02-19',
      token: env.SANITY_API_READ_TOKEN,
      useCdn: false,
    }),
    brand: {title: 'My Store'},
    studioPath: 'https://my-store.sanity.studio',
    pageDocuments: MAIN_DOCUMENTS,
    hub: () => hub,
    links: true, // kept by the hub
  })
}
```

It's cheap to build: create it per request where `env` is in scope.

### 3. Server entry (`server.ts`)

Run it before React Router, and put the request's preview state in the load context:

```ts
export default {
  async fetch(request: Request, env: Env, executionContext: ExecutionContext) {
    const visualEditor = createVisualEditor(env)
    const handled = await visualEditor.handle(request)
    if (handled) return handled
    const preview = await visualEditor.preview(request)

    // Hydrogen: createHydrogenContext({...}, {visualEditor: preview}) in app/lib/context.ts
    const hydrogenContext = await createHydrogenRouterContext(request, env, executionContext, {
      visualEditor: preview,
    })
    const handleRequest = createRequestHandler({
      build: await import('virtual:react-router/server-build'),
      mode: process.env.NODE_ENV,
      getLoadContext: () => hydrogenContext,
    })
    // Preview responses become `private, no-store`, so Oxygen's cache never keeps drafts.
    return visualEditor.finalize(preview, await handleRequest(request))
  },
}
```

### 4. Loaders and the root route

```tsx
// any loader: reads through the hub in preview (cached, updated live), else Sanity's CDN
export async function loader({context}: Route.LoaderArgs) {
  return {page: await context.visualEditor.fetch(PAGE_QUERY, {slug: 'home'})}
}

// app/root.tsx
import {VisualEditor} from 'sanity-plugin-visual-editor/react-router/client'

export async function loader({context}: Route.LoaderArgs) {
  return {visualEditor: context.visualEditor.props}
}

export default function App({loaderData}: Route.ComponentProps) {
  return (
    <>
      <Outlet />
      <VisualEditor {...loaderData.visualEditor} />
    </>
  )
}
```

`<VisualEditor>` mounts the bar (or answers the Studio's Visual Editor inside its frame), follows
the hub, and revalidates loaders when content changes. It loads nothing outside preview.

### 5. The bar's route (`app/routes.ts`)

```ts
route('__visual-editor', 'routes/visual-editor.tsx')
```

```tsx
// app/routes/visual-editor.tsx
import {PreviewBarFrame} from 'sanity-plugin-visual-editor/react-router/client'

export const loader = ({request, context}: Route.LoaderArgs) =>
  createVisualEditor(context.env).loadBar(request)

export default function VisualEditorBar({loaderData}: Route.ComponentProps) {
  return <PreviewBarFrame data={loaderData} />
}
```

With flat file routes, name the file `app/routes/[__visual-editor].tsx`: a leading `_` otherwise
makes a pathless layout. The bar's page is framed by the host and should fill it alone: have the
root layout skip the store's header, footer and cart on this path.

### 6. Content Security Policy (Hydrogen)

Hydrogen's `createContentSecurityPolicy` blocks both the direct hub connection and the Studio's
iframe. Allow them in `entry.server.tsx`:

```ts
createContentSecurityPolicy({
  shop: {checkoutDomain, storeDomain},
  connectSrc: ['wss://preview-hub.example.workers.dev', 'https://preview-hub.example.workers.dev'],
  frameAncestors: ['https://my-store.sanity.studio'],
})
```

The hub keeps a local copy of your dataset for instant updates. Large document types that preview pages rarely read can stay out of it, set as Worker vars (comma-separated):

| Var                                 | Default                  | Effect                                                                                                 |
| ----------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------ |
| `PREVIEW_HUB_ON_DEMAND_TYPES`       | `product,productVariant` | Not bulk-loaded; a document is fetched only when a held result references it. `""` loads every type.   |
| `PREVIEW_HUB_LISTEN_EXCLUDED_TYPES` | `productVariant`         | Left out of the `/listen` stream (so also on demand). For types no preview reads. `""` listens to all. |

```jsonc
// wrangler.jsonc
"vars": {"PREVIEW_HUB_ON_DEMAND_TYPES": "formSubmission", "PREVIEW_HUB_LISTEN_EXCLUDED_TYPES": "formSubmission"}
```

## Quick Start (Next.js App Router × Sanity × Cloudflare)

For `next-sanity` sites on Cloudflare Workers through OpenNext.

**How live preview works.** Nothing new to learn: Server Components fetch, as always. In draft mode, Next skips every cache, so each render reads fresh data. The site reads it through the preview hub, which keeps each result in memory with the Studio's unsaved edits applied. The tab follows the hub over a WebSocket and calls `router.refresh()` when a result the page read changes. Then the Server Components run again and read the new result. There's no client-side data and no `revalidateTag`: the cache is for published visitors, and draft requests never touch it.

### 1. Sanity Studio (`sanity.config.ts`)

The same `visualEditor({...})` as above, with `previewMode.enable` set to your `next-sanity` draft-mode route (e.g. `/api/draft-mode/enable` from `defineEnableDraftMode`).

### 2. Server config (`lib/visual-editor.ts`)

```ts
import {getCloudflareContext} from '@opennextjs/cloudflare'
import {createNextVisualEditor} from 'sanity-plugin-visual-editor/next'

const env = () => getCloudflareContext().env

export const visualEditor = createNextVisualEditor({
  client: client.withConfig({token}),
  brand: {title: 'My Store'},
  // visualEditorTool: 'editor', // only if `visualEditor({name: 'editor'})` renamed the tool
  pageDocuments: MAIN_DOCUMENTS, // the Studio's `resolve.mainDocuments`
  links: true, // kept by the hub (its PREVIEW_LINKS KV namespace)
  secret: () => process.env.VISUAL_EDITOR_SECRET ?? '', // any long random string
  hub: () => env().PREVIEW_HUB,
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
```

### 4. Reads: through the hub in draft mode

Wrap the fetch helper your Server Components already use:

```ts
export async function fetchSanity(options) {
  if (options.perspective !== 'published') {
    const hub = await visualEditor.hub() // null outside draft mode or without a hub
    if (hub) return {data: await hub.query(options.query, options.params ?? {})}
  }
  return sanityFetch(options)
}
```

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

### On Vercel or Netlify

The same setup without OpenNext, with three differences:

- **Step 2:** the hub is remote. Give the hub Worker a public URL and a `PREVIEW_HUB_SECRET`
  ([Sites not on Cloudflare](#sites-not-on-cloudflare-oxygen-vercel-netlify-node)), then:

  ```ts
  import {remotePreviewHub} from 'sanity-plugin-visual-editor/server'

  const hub = remotePreviewHub({
    url: process.env.PREVIEW_HUB_URL!,
    secret: process.env.PREVIEW_HUB_SECRET!,
  })

  export const visualEditor = createNextVisualEditor({
    // …as above
    hub: () => hub,
  })
  ```

- **Step 6:** skip it. With a remote hub, `live()` marks the ticket `direct`, and the tab asks
  `/api/preview/socket` for the hub's URLs and opens its socket on the hub itself, so no Worker
  entry is needed and no function holds the connection. The Studio's live edits do the same.
- **Step 7:** the site has no binding. Set `PREVIEW_HUB_URL`, `PREVIEW_HUB_SECRET` and
  `VISUAL_EDITOR_SECRET` as environment variables instead.

## Subpath Exports

| Subpath                                                             | Purpose                                                                                                                                                                            |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sanity-plugin-visual-editor`                                       | Core helpers (`sanityAttr`, `createSanityAttr`, `STUDIO_PREVIEW_PARAM`, protocol & path utilities)                                                                                 |
| `sanity-plugin-visual-editor/studio`                                | Sanity Studio plugin (`visualEditor`, `liveEditPlugin`, `defineLocations`, `defineDocuments`)                                                                                      |
| `sanity-plugin-visual-editor/sveltekit`                             | SvelteKit factory & hook (`createSvelteKitVisualEditor`, `handleVisualEditor`)                                                                                                     |
| `sanity-plugin-visual-editor/sveltekit/client`                      | SvelteKit components (`<VisualEditor />`, `<PreviewBarFrame />`)                                                                                                                   |
| `sanity-plugin-visual-editor/server`                                | Framework-agnostic server handlers, `createVisualEditorHandler`, `createPreviewRoutes`, `createPreviewHubClient`, `remotePreviewHub`, `hubLinkStore`, `renderPreviewLinkErrorHtml` |
| `sanity-plugin-visual-editor/host`                                  | Storefront host, click-to-edit overlays, & realtime subscriber (`connectVisualEditor`, `subscribePreviewEvents`)                                                                   |
| `sanity-plugin-visual-editor/bar`                                   | React + `@sanity/ui` bar UI (`mountPreviewBar`)                                                                                                                                    |
| `sanity-plugin-visual-editor/cloudflare`                            | Cloudflare Durable Object `PreviewHub`, Worker fetch handler, `PreviewHubBinding` entry point                                                                                      |
| `sanity-plugin-visual-editor/react-router` & `/react-router/client` | React Router / Hydrogen adapter (`createReactRouterVisualEditor`, `<VisualEditor>`)                                                                                                |
| `sanity-plugin-visual-editor/next` & `/next/client`                 | Next.js App Router adapter                                                                                                                                                         |

## Verification

After setup or upgrades, follow [TESTING.md](./TESTING.md) (designed for both humans and AI agents) to verify `/p/<code>` links, Visual Editor, click-to-edit overlays, keystroke live edits, Preview Hub stats and WebSockets end-to-end. It has a checklist per hosting setup: Cloudflare with a service binding, and a remote hub (Hydrogen on Oxygen, Next on Vercel or Netlify) with hub authorization, direct browser sockets and hub-kept short links.

## License

MIT
