# SvelteKit example

A minimal SvelteKit 3 storefront on Cloudflare Workers, wired as the root README's
**Quick Start (SvelteKit × Sanity × Cloudflare)** describes. CI type-checks and builds it against
the library in this repository, so it breaks when the README's setup stops compiling.

| README step              | File                                                                            |
| ------------------------ | ------------------------------------------------------------------------------- |
| 2. Server config         | `src/lib/server/visual-editor.ts`                                               |
| 3. Server hook           | `src/hooks.server.ts` (`handleSanity` is in `src/lib/sanity/client.server.ts`)  |
| 4. Preview bar page      | `src/routes/__visual-editor/`                                                   |
| 5. Storefront layout     | `src/routes/+layout.svelte` (`preview` comes from `+layout.server.ts`)          |
| 6. Click-to-edit         | `src/routes/(site)/+page.svelte`, `src/routes/(site)/pages/[slug]/+page.svelte` |
| 7. Preview hub Worker    | `workers/preview-hub/` (its own `wrangler.jsonc`)                               |
| `MAIN_DOCUMENTS`, search | `src/lib/routes.ts`                                                             |
| Environment variables    | `src/env.ts` (`$app/env/private`), `wrangler.jsonc`                             |

The Studio (README step 1) is not part of the example; use the same `MAIN_DOCUMENTS` list for its
`resolve.mainDocuments`.

## Run it

The example installs the library from this repository (`file:../..`), so build the library first:

```bash
# at the repository root
npm ci && npm run build

cd examples/sveltekit
npm install
cp .env.example .env   # fill in your project, a Viewer token and a long random secret
npm run check          # svelte-check, plus tsc for the hub Worker
npm run build          # vite build, plus a dry-run bundle of the hub Worker
npm run dev
```

`npm run build` needs `SANITY_API_READ_TOKEN` and `SANITY_PREVIEW_SECRET` to be set (SvelteKit
validates `src/env.ts` at build time); any placeholder value works for a build. CI uses
placeholders and never reaches Sanity.

The hub Worker bundles `groq-js` (an optional peer of the library, used only by
`sanity-plugin-visual-editor/cloudflare`), so it is a dev dependency here.

`.npmrc` sets `install-links` (the library is copied into `node_modules` like a registry install,
not symlinked) and `legacy-peer-deps` (`@sanity/sveltekit` still declares a SvelteKit 2 peer).

## Deploy

1. Create the KV namespace (`wrangler kv namespace create PREVIEW_LINKS`) and put its id in
   `wrangler.jsonc`.
2. Deploy the hub: set its token with
   `wrangler secret put SANITY_API_READ_TOKEN -c workers/preview-hub/wrangler.jsonc`, then
   `wrangler deploy -c workers/preview-hub/wrangler.jsonc`.
3. Deploy the site: `wrangler secret put SANITY_API_READ_TOKEN`,
   `wrangler secret put SANITY_PREVIEW_SECRET`, then `npm run build && wrangler deploy`.
