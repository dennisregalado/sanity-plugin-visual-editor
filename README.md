# sanity-plugin-visual-editor

Visual Editor, preview bar, click-to-edit overlays, short preview links, and Cloudflare realtime live edits for **Sanity + SvelteKit** (and Next.js).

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
import {kvStore, type PreviewHubFetcher} from 'sanity-plugin-visual-editor/server'
import {createSvelteKitVisualEditor} from 'sanity-plugin-visual-editor/sveltekit'

export const visualEditor = createSvelteKitVisualEditor({
  secret: () => SANITY_PREVIEW_SECRET,
  client: serverClient,
  brand: {title: 'My Store'},
  studioPath: '/studio',
  pageDocuments: MAIN_DOCUMENTS,
  search: {routes, types},
  links: {store: () => kvStore(env.PREVIEW_LINKS)},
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

### 4. Storefront Layout (`src/routes/+layout.svelte`)

```svelte
<script lang="ts">
  import {goto, refreshAll} from '$app/navigation'
  import {page} from '$app/state'
  import type {PreviewBarHost} from 'sanity-plugin-visual-editor/host'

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
```

### 5. Click-to-Edit Annotations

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

### 6. Cloudflare Realtime Preview Hub Worker (`workers/preview-hub/src/index.ts`)

```ts
export {PreviewHub, default} from 'sanity-plugin-visual-editor/cloudflare'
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

## Subpath Exports

| Subpath                                             | Purpose                                                                                                          |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `sanity-plugin-visual-editor`                       | Core helpers (`sanityAttr`, `createSanityAttr`, `STUDIO_PREVIEW_PARAM`, protocol & path utilities)               |
| `sanity-plugin-visual-editor/studio`                | Sanity Studio plugin (`visualEditor`, `liveEditPlugin`, `defineLocations`, `defineDocuments`)                    |
| `sanity-plugin-visual-editor/sveltekit`             | SvelteKit factory & hook (`createSvelteKitVisualEditor`, `handleVisualEditor`)                                   |
| `sanity-plugin-visual-editor/server`                | Framework-agnostic server handlers, `createPreviewHubClient`, `kvStore`, `renderPreviewLinkErrorHtml`            |
| `sanity-plugin-visual-editor/host`                  | Storefront host, click-to-edit overlays, & realtime subscriber (`connectVisualEditor`, `subscribePreviewEvents`) |
| `sanity-plugin-visual-editor/bar`                   | React + `@sanity/ui` bar UI (`mountPreviewBar`)                                                                  |
| `sanity-plugin-visual-editor/cloudflare`            | Cloudflare Durable Object `PreviewHub` + Worker fetch handler                                                    |
| `sanity-plugin-visual-editor/next` & `/next/client` | Next.js App Router adapter                                                                                       |

## Verification

After setup or upgrades, follow [TESTING.md](./TESTING.md) (designed for both humans and AI agents) to verify `/p/<code>` links, Visual Editor, click-to-edit overlays, keystroke live edits, Preview Hub stats, and Cloudflare WebSocket `101` upgrades end-to-end.

## License

MIT
