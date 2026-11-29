# Agent Verification Playbook (`TESTING.md`)

Run this checklist after completing `README.md` setup (or upgrading `sanity-plugin-visual-editor`) on any **SvelteKit × Sanity × Cloudflare** or **Next.js × Sanity × Cloudflare** project.

Every check below has concrete pass/fail criteria so an AI agent or developer can verify the full stack in ~2 minutes without leaving dirty edits in Sanity.

---

## 0. Start Local Services

Run both the app dev server and the local Cloudflare Preview Hub worker:

```bash
# Terminal 1: Storefront + embedded Studio (e.g. http://localhost:5173 or http://localhost:3000)
bun run dev

# Terminal 2: Realtime Preview Hub Durable Object (http://localhost:8787)
cd workers/preview-hub && bun run dev
```

Set `BASE_URL` to your app's local origin (`http://localhost:5173` for SvelteKit, `http://localhost:3000` for Next.js).

> **Note on WebSockets in dev:** `vite dev` and `next dev` do not forward WebSocket `upgrade` requests to app hooks/routes. In dev mode, `subscribePreviewEvents` and `liveEditPlugin` automatically fall back to `GET /api/preview/events` (`polling >= 1`) and `POST /api/preview/live-edit`. To verify real `101` WebSockets (`sockets >= 1`), run Check 7b against `wrangler dev` (`bun run build && bun run preview`).

---

## 1. Expired Short Preview Link (`/p/<code>`)

1. Navigate to `${BASE_URL}/p/nonexistent-e2e-check`.
2. **Pass criteria:**
   - HTTP status is **404** (not a framework 500 or generic storefront 404).
   - Response is the styled HTML error screen (custom `renderLinkError` or default `"Preview link expired"` with brand title) and includes `<meta name="robots" content="noindex" />`.
   - Zero console errors.

---

## 2. Studio Visual Editor (`/studio/visual-editor`)

1. Navigate to `${BASE_URL}/studio/visual-editor?preview=/` (sign in to Sanity Studio if prompted).
2. **Pass criteria:**
   - Top toolbar renders: Workspace menu, Perspective/Releases menu, Page picker, Search, Viewport toggle, Inspector toggle, Share button, Exit.
   - Center `iframe[title="Preview"]` loads `/` (`200`) and the right-hand Studio Document Pane opens the page's document.
   - Network shows `POST /api/preview/live-edit/session?sanity-preview-secret=...` → **204 No Content**.
   - Zero console errors or 404/500 responses on `/__visual-editor/*` or `/api/preview/*`.

---

## 3. Click-to-Edit Overlays (`sanityAttr`)

1. Inside `/studio/visual-editor?preview=/`, ensure the **Inspector** button is active (`Deactivate inspector` / `[aria-pressed="true"]`).
2. Inspect `iframe[title="Preview"]` for `[data-sanity]` attributes.
3. Hover an annotated element (e.g. a hero heading) and click it.
4. **Pass criteria:**
   - At least one `[data-sanity]` element is present inside the preview iframe (`id=...;type=...;path=...`).
   - Hovering draws the blue overlay bounding box and field label pill.
   - Clicking opens/focuses the matching field in the Studio Document Pane.

---

## 4. Keystroke Live-Edit Round-Trip (Non-Destructive)

1. Wait ~2–3 seconds after `/studio/visual-editor?preview=/` loads so the storefront subscriber connects (`polling >= 1` in dev, or `sockets >= 1` in Workers).
2. Pick a visible text field in the focused Document Pane (e.g. a heading). Record its exact original value.
3. Append `" E2E"` to the input (**do not publish**).
4. **Pass criteria:**
   - `POST /api/preview/live-edit` returns **202 Accepted** (never `401` or `503`).
   - Within ~1 second, the matching element inside `iframe[title="Preview"]` updates live to include `" E2E"`.
5. **Cleanup (mandatory):** Immediately revert the input to its exact original value, wait ~2 seconds, and confirm both the input and the storefront iframe match the original text.

---

## 5. Standalone Preview Bar (`/__visual-editor`)

1. With preview mode active, navigate to `${BASE_URL}/`.
2. **Pass criteria:**
   - `iframe[title="Sanity preview bar"][src*="/__visual-editor"]` mounts cleanly.
   - `GET /__visual-editor/document?path=%2F` returns **200**.
   - **Search** (signed in) opens the Studio's own search, filtered to your configured document types; picking a result opens its page.
   - **Perspective** menu opens and lists Drafts / Published / Releases.
   - **Share** opens, calls `POST /__visual-editor/share` (**200**), and displays a `/p/<code>` link + QR code. Save that `/p/<code>` URL for Check 6.

---

## 6. Valid Short Preview Link Round-Trip (`/p/<code>`)

1. In the standalone preview bar's menu, click **Exit preview** (`POST /__visual-editor/exit` → **204**).
2. Reload `${BASE_URL}/` and confirm `iframe[title="Sanity preview bar"]` is gone (`count === 0`) and `[data-sanity]` count is `0`.
3. Navigate to the `/p/<code>` URL minted in Check 5.
4. **Pass criteria:**
   - Redirects (`307`) to `/` and sets the preview + perspective cookies (`Set-Cookie` headers).
   - Preview bar re-mounts on `/` with the shared perspective active.

---

## 7. Realtime Preview Hub & WebSocket Check (`/api/preview/hub/stats`)

### 7a. Local Dev (`vite dev` / `next dev`)

While `${BASE_URL}/` is open in preview mode, fetch `${BASE_URL}/api/preview/hub/stats` in another tab:

- **Pass criteria (`200 OK` JSON):**
  - `mirror: true`
  - `entries > 0` and `local.ok > 0`
  - `polling >= 1` (HTTP long-poll fallback active)
  - `upstream.Listener.error === ""` and `upstream["Live Content API"].error === ""`

### 7b. Cloudflare Worker (`wrangler dev` or Deployed Preview)

Build and run the Worker locally (SvelteKit: `bun run build && bun run preview`; Next.js: `opennextjs-cloudflare build && wrangler dev` with custom `worker.ts`), open a `/p/<code>` preview tab, and fetch `/api/preview/hub/stats`:

- **Pass criteria:**
  - **`sockets >= 1`** and `polling === 0` (confirms real `101 Switching Protocols` WebSocket upgrade to `PreviewHub`).

---

## 8. Studio Thumbnail & Production Isolation

1. While preview mode is active, navigate to `${BASE_URL}/?studio-preview`.
   - **Pass:** Preview bar does **not** mount; published content is served (no drafts).
2. Exit preview mode and inspect `${BASE_URL}/`.
   - **Pass:** `0` `[data-sanity]` attributes in the DOM; `/__visual-editor` and `/api/preview/hub/stats` reject non-preview requests (`403` / `404`).

---

## Common Failure Signatures

| Symptom                                                                                            | Likely Cause                                                                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/preview/live-edit/session` returns `204`, followed by `401 POST /api/preview/live-edit` | Server handler used `event.cookies.set(...)` on a direct `new Response(...)` instead of appending `Set-Cookie` headers directly on the `Response`.                                                               |
| `HTTP 503 Worker "...-preview-hub" not found`                                                      | Local `workers/preview-hub` (`wrangler dev`) is not running, or `PREVIEW_HUB` service binding name in `wrangler.jsonc` does not match.                                                                           |
| `polling: 0` and `sockets: 0` in `vite dev` / `next dev`                                           | Preview hub subscriber did not mount (`connectVisualEditor`), or WebSocket open-timeout is missing.                                                                                                              |
| `sockets: 0` on Cloudflare Worker (`wrangler dev` / prod)                                          | In SvelteKit: `visualEditor.handle` must run **before** other hooks that wrap responses. In Next.js: WebSocket upgrades must be intercepted in the OpenNext custom `worker.ts` before `openNextHandler.fetch()`. |
| `0` `[data-sanity]` elements in Check 3                                                            | Storefront components have not wired `{...sanityAttr(doc, path, { enabled: preview })}` yet, or `enabled` is `false`.                                                                                            |
