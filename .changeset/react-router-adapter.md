---
'sanity-plugin-visual-editor': minor
---

React Router (v7, framework mode) adapter: `sanity-plugin-visual-editor/react-router` (`createReactRouterVisualEditor`) and `/react-router/client` (`<VisualEditor>`, `<PreviewBarFrame>`), with a buildable Cloudflare Workers example in `examples/react-router`. It is held to the same conformance tests as the SvelteKit and Next.js adapters, and the bar renders the same.

React Router has no preview mode of its own, so the adapter is built on a new framework-neutral `createWebVisualEditor` in `/server`, for any such framework: preview is a signed editor-session cookie the Studio starts at `/preview/enable` (the Visual Editor tool's default `previewMode.enable`) after checking its preview secret, or a short link's signed link session, which can't mint links. One `handle(request)` answers every route, WebSocket upgrades included; `finalize` marks pages rendered in preview `private, no-store`.

The bar stays out of the server build: `/react-router/client` loads it through the package's `#react-router-bar` import, which resolves to a stub under the `workerd`, `worker` and `node` conditions (Cloudflare's Vite plugin also sets `browser` for the Worker build). The example's Worker uploads about 290 KiB gzipped; with the bar in it, it would be over 4 MiB.
