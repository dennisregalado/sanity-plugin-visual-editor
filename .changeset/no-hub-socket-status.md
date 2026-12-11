---
'sanity-plugin-visual-editor': patch
---

Switching the bar to Published no longer crashes `vite dev` for apps on Cloudflare's Vite plugin (React Router, TanStack Start). With no preview hub to follow, the tab's WebSocket upgrade was refused with `204`; the plugin's dev proxy (miniflare) builds a `Response` with a body from a refused upgrade, which throws for a `204`, and the uncaught error ended the dev server. The upgrade is now refused with `404`. The tab can't see the status either way: it falls back to the long poll, whose `204` still stops it. Found by the browser tests.
