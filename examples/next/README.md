# Next.js example

A minimal Next.js App Router site on Cloudflare Workers (OpenNext), wired as the root README's
**Quick Start (Next.js App Router × Sanity × Cloudflare)** describes. CI type-checks and builds it
against the library in this repository, so it breaks when the README's setup stops compiling.

| README step                       | File                                                                                |
| --------------------------------- | ----------------------------------------------------------------------------------- |
| 2. Server config                  | `lib/visual-editor.ts` (`client`, `token` and `sanityFetch` are in `lib/sanity.ts`) |
| 3. Routes                         | `app/%5F_visual-editor/`, `app/p/[code]/`, `app/api/preview/[...path]/`             |
| 4. Hub-aware fetch helper         | `lib/fetch.ts`                                                                      |
| 5. Root layout                    | `app/layout.tsx`                                                                    |
| 6. Worker entry                   | `worker.ts` (`main` in `wrangler.jsonc`)                                            |
| 7. Bindings                       | `wrangler.jsonc`, `wrangler.dev.jsonc`, `cloudflare-env.d.ts`                       |
| Draft mode (`previewMode.enable`) | `app/api/draft-mode/enable/route.ts`                                                |
| `MAIN_DOCUMENTS`                  | `lib/routes.ts`                                                                     |
| Click-to-edit                     | `app/(site)/page.tsx`, `app/(site)/pages/[slug]/page.tsx`                           |

The preview hub Worker is the SvelteKit example's (`../sveltekit/workers/preview-hub`). The Studio
is not part of the example; point its `previewMode.enable` at `/api/draft-mode/enable` and use the
same `MAIN_DOCUMENTS` list for `resolve.mainDocuments`.

The site's pages render per request (`export const dynamic = 'force-dynamic'` in
`app/(site)/layout.tsx`) so the example builds without reaching Sanity.

## Run it

The example installs the library from this repository (`file:../..`), so build the library first:

```bash
# at the repository root
npm ci && npm run build

cd examples/next
npm install
cp .env.example .env.local   # fill in your project, a Viewer token and a long random secret
npm run check                # next typegen + tsc
npm run build:worker         # next build through OpenNext, then a dry-run Worker bundle
npm run dev                  # run the hub with `wrangler dev` alongside for live preview
```

`.npmrc` sets `install-links`: the library is copied into `node_modules` like a registry install,
not symlinked, so it resolves React and Next from this app.

## Deploy

1. Deploy the hub Worker first (see the SvelteKit example's README).
2. Create the KV namespace (`wrangler kv namespace create PREVIEW_LINKS`) and put its id in
   `wrangler.jsonc`.
3. `wrangler secret put SANITY_API_READ_TOKEN`, `wrangler secret put VISUAL_EDITOR_SECRET`, then
   `npm run deploy`.
