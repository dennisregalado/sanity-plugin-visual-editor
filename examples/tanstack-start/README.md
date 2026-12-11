# TanStack Start example

A minimal TanStack Start storefront on Cloudflare Workers, wired as the root README's
**Quick Start (TanStack Start × Sanity × Cloudflare)** describes. CI type-checks and builds it
against the library in this repository, so it breaks when the README's setup stops compiling.

| README step              | File                                                                         |
| ------------------------ | ---------------------------------------------------------------------------- |
| 2. Server config         | `src/lib/visual-editor.server.ts` (also `fetchSanity`, the hub-aware reader) |
| 3. Server entry          | `src/server.ts` (`main` in `wrangler.jsonc`)                                 |
| 4. Loaders               | `src/lib/sanity.functions.ts` (server functions)                             |
| 5. Root layout           | `src/routes/__root.tsx`                                                      |
| 6. Preview bar page      | `src/routes/[__visual-editor].tsx`                                           |
| Click-to-edit            | `src/routes/_site/index.tsx`, `src/routes/_site/pages/$slug.tsx`             |
| Bindings                 | `wrangler.jsonc`, `src/worker-env.d.ts`                                      |
| `MAIN_DOCUMENTS`, search | `src/lib/routes.ts`                                                          |

The preview hub Worker is the SvelteKit example's (`../sveltekit/workers/preview-hub`). The Studio
is not part of the example; point its `previewMode.enable` at `/api/preview-mode/enable` and use
the same `MAIN_DOCUMENTS` list for `resolve.mainDocuments`.

`src/routeTree.gen.ts` is TanStack Router's generated route tree: `vite dev` and `vite build`
rewrite it, and it is committed so `npm run check` works before a build.

## Run it

The example installs the library from this repository (`file:../..`), so build the library first:

```bash
# at the repository root
npm ci && npm run build

cd examples/tanstack-start
npm install
cp .env.example .dev.vars   # a Viewer token and a long random secret
npm run check               # tsc
npm run build               # vite build, then a dry-run bundle of the site Worker
npm run check:size          # the Worker's gzipped size against its budget
npm run dev                 # runs in workerd; run the hub with `wrangler dev` alongside
```

`.npmrc` sets `install-links`: the library is copied into `node_modules` like a registry install,
not symlinked, so it resolves React from this app.

The Cloudflare Vite plugin is pinned to 1.x, which reads `wrangler.jsonc` as TanStack Start's
Cloudflare guide describes; 2.x moves the config to `cloudflare.config.ts`.

## Deploy

1. Deploy the hub Worker first (see the SvelteKit example's README). It must stay private:
   `workers_dev` and `preview_urls` off, no routes, and a `PREVIEW_HUB_SECRET`.
2. Create the KV namespace (`wrangler kv namespace create PREVIEW_LINKS`) and put its id in
   `wrangler.jsonc`.
3. `wrangler secret put SANITY_API_READ_TOKEN`, `wrangler secret put VISUAL_EDITOR_SECRET` and,
   with the hub's secret set, `wrangler secret put PREVIEW_HUB_SECRET`; then `npm run deploy`.
