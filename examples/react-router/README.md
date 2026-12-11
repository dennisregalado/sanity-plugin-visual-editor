# React Router example

A minimal React Router v7 (framework mode) site on Cloudflare Workers, wired as the root README's
**Quick Start (React Router × Sanity × Cloudflare)** describes. CI type-checks and builds it
against the library in this repository, so it breaks when the README's setup stops compiling.

| README step              | File                                                                          |
| ------------------------ | ----------------------------------------------------------------------------- |
| 2. Server config         | `app/lib/visual-editor.server.ts` (`client` is in `app/lib/sanity.server.ts`) |
| 3. Worker entry          | `workers/app.ts` (`main` in `wrangler.jsonc`)                                 |
| 4. Reads in loaders      | `app/lib/fetch.server.ts`                                                     |
| 5. Root route            | `app/root.tsx`                                                                |
| 6. Preview bar route     | `app/routes/visual-editor.tsx` (`app/routes.ts`)                              |
| 7. Bindings              | `wrangler.jsonc`, `worker-env.d.ts`                                           |
| Click-to-edit            | `app/routes/home.tsx`, `app/routes/page.tsx`                                  |
| `MAIN_DOCUMENTS`, search | `app/lib/routes.ts`                                                           |

The preview hub Worker is the SvelteKit example's (`../sveltekit/workers/preview-hub`). The Studio
is not part of the example; set its `previewMode.enable` to `/api/preview-mode/enable` and use the
same `MAIN_DOCUMENTS` list for `resolve.mainDocuments`.

## Run it

The example installs the library from this repository (`file:../..`), so build the library first:

```bash
# at the repository root
npm ci && npm run build

cd examples/react-router
npm install
cp .env.example .dev.vars   # fill in a Viewer token and a long random secret
npm run check               # react-router typegen + tsc
npm run build               # react-router build, then a dry-run Worker bundle
npm run check:size          # the Worker's gzipped size against its budget
npm run dev                 # run the hub with `wrangler dev` alongside for live preview
```

`npm run check:size` (`scripts/check-worker-size.mjs`) fails when the site Worker grows past its
budget: the bar and the Studio behind it must stay out of the server build (about 290 KiB
gzipped today; with the bar in it, over 4 MiB).

`.npmrc` sets `install-links`: the library is copied into `node_modules` like a registry install,
not symlinked, so it resolves React and React Router from this app.

The example uses `@cloudflare/vite-plugin` 1.x, which reads `wrangler.jsonc` like the other
examples' deploys do; its 2.x line targets React Router v8 and its own `cloudflare.config.ts`.

## Deploy

1. Deploy the hub Worker first (see the SvelteKit example's README).
2. Create the KV namespace (`wrangler kv namespace create PREVIEW_LINKS`) and put its id in
   `wrangler.jsonc`, with your `SANITY_PROJECT_ID` and `SANITY_DATASET`.
3. `wrangler secret put SANITY_API_READ_TOKEN`, `wrangler secret put VISUAL_EDITOR_SECRET` (and
   `PREVIEW_HUB_SECRET`, the hub's own value, if the hub has one), then `npm run deploy`.
