---
'sanity-plugin-visual-editor': minor
---

Production hardening.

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
