# Agent Verification Playbook (`TESTING.md`)

Run this checklist after completing `README.md` setup (or upgrading `sanity-plugin-visual-editor`) on any **SvelteKit**, **Next.js** or **Hydrogen / React Router** × Sanity project.

Every check below has concrete pass/fail criteria so an AI agent or developer can verify the full stack in a few minutes without leaving dirty edits in Sanity.

---

## How this checklist is organised

The realtime Preview Hub always runs on Cloudflare. How the site reaches it decides which checklists apply:

| Setup                                                                                     | Run                                                                                          |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **A. Cloudflare site with a service binding** (SvelteKit or Next via OpenNext on Workers) | [Shared checks](#shared-checks-every-setup) + [A](#a-cloudflare-site-with-a-service-binding) |
| **B. Remote hub** (Hydrogen on Oxygen, Next on Vercel/Netlify, any site on Node)          | [Shared checks](#shared-checks-every-setup) + [B](#b-remote-hub-oxygen-vercel-netlify-node)  |
| **Both** (a Cloudflare site and a remote site share one hub with `PREVIEW_HUB_SECRET`)    | All of the above, plus [A5](#a5-previewhubbinding-when-the-hub-also-has-a-public-url)        |

Placeholders used in `curl` commands:

```bash
BASE_URL=http://localhost:5173            # the site: 5173 SvelteKit, 3000 Next, 3000 Hydrogen (or the deployed origin)
HUB_URL=https://preview-hub.example.workers.dev   # setup B only: the hub worker's public URL
PREVIEW_HUB_SECRET=...                    # setup B only: the secret shared by the hub and the site
PREVIEW_COOKIE='__sanity_preview=...'     # copy from DevTools → Application → Cookies after entering preview
```

`curl -s -o /dev/null -w '%{http_code}\n' <url>` prints only the status code. `jq` is used to read JSON.

---

## Shared Checks (Every Setup)

Start the site (and, for setup A in dev, the local hub; see [A0](#a0-start-local-services)) before running these.

### 1. Expired Short Preview Link (`/p/<code>`)

1. Navigate to `${BASE_URL}/p/nonexistent-e2e-check`.
2. **Pass criteria:**
   - HTTP status is **404** (not a framework 500 or generic storefront 404).
   - Response is the styled HTML error screen (custom `renderLinkError` or default `"Preview link expired"` with brand title) and includes `<meta name="robots" content="noindex" />`.
   - Zero console errors.

```bash
curl -s -o /dev/null -w '%{http_code}\n' "$BASE_URL/p/nonexistent-e2e-check"   # 404
```

---

### 2. Studio Visual Editor (`/studio/visual-editor`)

1. Navigate to `${BASE_URL}/studio/visual-editor?preview=/` (sign in to Sanity Studio if prompted). For a Studio hosted elsewhere (e.g. `https://my-store.sanity.studio`, typical with Hydrogen), open its Visual Editor tool instead.
2. **Pass criteria:**
   - Top toolbar renders: Workspace menu, Perspective/Releases menu, Page picker, Search, Viewport toggle, Inspector toggle, Share button, Exit.
   - Center `iframe[title="Preview"]` loads `/` (`200`) and the right-hand Studio Document Pane opens the page's document.
   - Network shows `POST /api/preview/live-edit/session?sanity-preview-secret=...` → **204 No Content**.
   - Zero console errors or 404/500 responses on `/__visual-editor/*` or `/api/preview/*`.

---

### 3. Click-to-Edit Overlays (`sanityAttr`)

1. Inside `/studio/visual-editor?preview=/`, ensure the **Inspector** button is active (`Deactivate inspector` / `[aria-pressed="true"]`).
2. Inspect `iframe[title="Preview"]` for `[data-sanity]` attributes.
3. Hover an annotated element (e.g. a hero heading) and click it.
4. **Pass criteria:**
   - At least one `[data-sanity]` element is present inside the preview iframe (`id=...;type=...;path=...`).
   - Hovering draws the blue overlay bounding box and field label pill.
   - Clicking opens/focuses the matching field in the Studio Document Pane.

---

### 4. Keystroke Live-Edit Round-Trip (Non-Destructive)

1. Wait ~2–3 seconds after `/studio/visual-editor?preview=/` loads so the storefront subscriber connects (`polling >= 1` in dev, or `sockets >= 1` once WebSockets open; see A2/A3 or B4).
2. Pick a visible text field in the focused Document Pane (e.g. a heading). Record its exact original value.
3. Append `" E2E"` to the input (**do not publish**).
4. **Pass criteria:**
   - Setup A: `POST /api/preview/live-edit` returns **202 Accepted** (never `401` or `503`), or edits flow over `/api/preview/live-edit/socket` (`101`).
   - Setup B: the Studio sends edits over a WebSocket on the **hub's** origin (`wss://<hub>/socket?token=...`, `101`); see [B3](#b3-the-browser-connects-to-the-hub-directly).
   - Within ~1 second, the matching element inside `iframe[title="Preview"]` updates live to include `" E2E"`.
5. **Cleanup (mandatory):** Immediately revert the input to its exact original value, wait ~2 seconds, and confirm both the input and the storefront iframe match the original text.

---

### 5. Standalone Preview Bar (`/__visual-editor`)

1. With preview mode active, navigate to `${BASE_URL}/`.
2. **Pass criteria:**
   - `iframe[title="Sanity preview bar"][src*="/__visual-editor"]` mounts cleanly.
   - `GET /__visual-editor/document?path=%2F` returns **200**.
   - **Search** (signed in) opens the Studio's own search, filtered to your configured document types; picking a result opens its page.
   - **Perspective** menu opens and lists Drafts / Published / Releases.
   - **Share** opens, calls `POST /__visual-editor/share` (**200**), and displays a `/p/<code>` link + QR code. Save that `/p/<code>` URL for Check 6 (and B5).

```bash
curl -s -o /dev/null -w '%{http_code}\n' -H "cookie: $PREVIEW_COOKIE" "$BASE_URL/__visual-editor/document?path=%2F"   # 200
curl -s -o /dev/null -w '%{http_code}\n' "$BASE_URL/__visual-editor/document?path=%2F"                                # 404 (no preview)
```

---

### 6. Valid Short Preview Link Round-Trip (`/p/<code>`)

1. In the standalone preview bar's menu, click **Exit preview** (`POST /__visual-editor/exit` → **204**).
2. Reload `${BASE_URL}/` and confirm `iframe[title="Sanity preview bar"]` is gone (`count === 0`) and `[data-sanity]` count is `0`.
3. Navigate to the `/p/<code>` URL minted in Check 5.
4. **Pass criteria:**
   - Redirects (`307`) to `/` and sets the preview + perspective cookies (`Set-Cookie` headers).
   - Preview bar re-mounts on `/` with the shared perspective active.

```bash
curl -s -D - -o /dev/null "$BASE_URL/p/<code>" | grep -iE '^(HTTP|location|set-cookie)'
# HTTP/… 307, location: /, set-cookie: __sanity_preview_link=…, set-cookie: <perspective cookie>=…
```

---

### 7. Studio Thumbnail & Production Isolation

1. While preview mode is active, navigate to `${BASE_URL}/?studio-preview`.
   - **Pass:** Preview bar does **not** mount; published content is served (no drafts).
2. Exit preview mode and inspect `${BASE_URL}/`.
   - **Pass:** `0` `[data-sanity]` attributes in the DOM; `/__visual-editor` and `/api/preview/hub/stats` reject non-preview requests (`403` / `404`).

```bash
curl -s -o /dev/null -w '%{http_code}\n' "$BASE_URL/api/preview/hub/stats"                        # 403
curl -s -o /dev/null -w '%{http_code}\n' -H 'accept: application/json' "$BASE_URL/api/preview/socket"   # 403
```

---

## A. Cloudflare Site with a Service Binding

The site binds the hub worker as `PREVIEW_HUB` (`"services": [{"binding": "PREVIEW_HUB", "service": "<hub worker>"}]`). Without `PREVIEW_HUB_SECRET`, the hub must have **no public URL**.

### A0. Start Local Services

Run both the app dev server and the local Cloudflare Preview Hub worker:

```bash
# Terminal 1: Storefront + embedded Studio (e.g. http://localhost:5173 or http://localhost:3000)
bun run dev

# Terminal 2: Realtime Preview Hub Durable Object (http://localhost:8787)
cd workers/preview-hub && bun run dev
```

> **Note on WebSockets in dev:** `vite dev` and `next dev` do not forward WebSocket `upgrade` requests to app hooks/routes. In dev mode, `subscribePreviewEvents` and `liveEditPlugin` automatically fall back to `GET /api/preview/events` (`polling >= 1`) and `POST /api/preview/live-edit`. To verify real `101` WebSockets (`sockets >= 1`), run Check A3 against `wrangler dev` (`bun run build && bun run preview`).

### A1. Hub Has No Public Access (No Secret)

If the hub worker has **no** `PREVIEW_HUB_SECRET`, it trusts every request:

- **Pass:** `wrangler.jsonc` of the hub has `workers_dev = false` and no `routes`, so the only way in is the binding. (`curl` against any `*.workers.dev` URL for the hub fails to resolve or returns Cloudflare's 404.)
- If the hub needs a public URL (setup B also in use), set `PREVIEW_HUB_SECRET` and run [A5](#a5-previewhubbinding-when-the-hub-also-has-a-public-url).

### A2. Realtime Hub Stats in Local Dev (`vite dev` / `next dev`)

While `${BASE_URL}/` is open in preview mode, fetch `${BASE_URL}/api/preview/hub/stats` in another tab:

- **Pass criteria (`200 OK` JSON):**
  - `mirror: true`
  - `entries > 0` and `local.ok > 0`
  - `polling >= 1` (HTTP long-poll fallback active)
  - `upstream.Listener.error === ""` and `upstream["Live Content API"].error === ""`

### A3. WebSockets on the Worker (`wrangler dev` or Deployed Preview)

Build and run the Worker locally (SvelteKit: `bun run build && bun run preview`; Next.js: `opennextjs-cloudflare build && wrangler dev` with custom `worker.ts`), open a `/p/<code>` preview tab, and fetch `/api/preview/hub/stats`:

- **Pass criteria:**
  - **`sockets >= 1`** and `polling === 0` (confirms real `101 Switching Protocols` WebSocket upgrade to `PreviewHub`).

### A4. Same-Origin Socket, No Request Before It

1. Open `${BASE_URL}/` in preview mode with DevTools → Network (filter: `socket`).
2. **Pass criteria:**
   - The first request to `/api/preview/socket` is the WebSocket upgrade itself (`101`, type `websocket`, same origin as the site). There is **no** preceding plain `GET /api/preview/socket` returning JSON.
   - No request goes to a `*.workers.dev` hub URL from the browser.
3. A plain `GET` with preview cookies answers **426** (a binding has no direct URLs to hand out):

```bash
curl -s -o /dev/null -w '%{http_code}\n' -H 'accept: application/json' -H "cookie: $PREVIEW_COOKIE" "$BASE_URL/api/preview/socket"   # 426
```

> Next.js tabs authenticate with a live ticket (`?ticket=…`) instead of the cookie: copy the socket URL from DevTools and append it to `$BASE_URL/api/preview/socket`.

### A5. `PreviewHubBinding` When the Hub Also Has a Public URL

When the hub has `PREVIEW_HUB_SECRET` (because remote sites use it too), Cloudflare sites must bind the `PreviewHubBinding` entry point:

```jsonc
"services": [{"binding": "PREVIEW_HUB", "service": "preview-hub", "entrypoint": "PreviewHubBinding"}]
```

- **Pass criteria:**
  - `${BASE_URL}/api/preview/hub/stats` (in preview) returns **200** with hub stats, not a `401` passed through from the hub. Bindings are served unsigned.
  - A4 and A3 still pass (same-origin `101`, `sockets >= 1`).
  - The hub's public URL still refuses unsigned requests (B1).

---

## B. Remote Hub (Oxygen, Vercel, Netlify, Node)

The hub worker has a public URL and a `PREVIEW_HUB_SECRET`. The site uses `remotePreviewHub({url: PREVIEW_HUB_URL, secret: PREVIEW_HUB_SECRET})` and has no binding. Serverless functions can't hold WebSockets, so browsers connect to the hub directly with a 10-minute token.

### B0. Configuration

- **Pass criteria:**
  - Hub worker: `wrangler secret list` shows `PREVIEW_HUB_SECRET`; the worker has `workers_dev = true` or a route.
  - Site: `PREVIEW_HUB_URL`, `PREVIEW_HUB_SECRET` (same value as the hub) and the preview secret (`VISUAL_EDITOR_SECRET` for Next, `SANITY_PREVIEW_SECRET` for Hydrogen) are set as environment variables.

### B1. Hub Authorization (Scriptable)

Unsigned requests are refused:

```bash
for path in /stats /events /socket /links/abcdefghijkl; do
  printf '%-22s ' "$path"; curl -s -o /dev/null -w '%{http_code}\n' "$HUB_URL$path"
done                                                                                          # all 401
curl -s -o /dev/null -w '%{http_code}\n' -X POST -d '{}' "$HUB_URL/query"                    # 401
curl -s -o /dev/null -w '%{http_code}\n' -H 'x-preview-hub-auth: 9999999999.forged' "$HUB_URL/stats"   # 401
```

Get a browser token from the site (needs preview mode, see B2):

```bash
CONNECT=$(curl -s -H 'accept: application/json' -H "cookie: $PREVIEW_COOKIE" "$BASE_URL/api/preview/socket")
TOKEN=$(echo "$CONNECT" | jq -r '.events' | sed 's/.*[?&]token=//')
```

A token opens **only** `/socket` and `/events`, with CORS `*`:

```bash
curl -s -D - -o /dev/null "$HUB_URL/events?token=$TOKEN&timeout=5000" | grep -iE '^(HTTP|access-control-allow-origin)'
# HTTP/… 200, access-control-allow-origin: *   (answers within ~5 s)

curl -s -o /dev/null -w '%{http_code}\n' --http1.1 --max-time 3 \
  -H 'connection: upgrade' -H 'upgrade: websocket' -H 'sec-websocket-version: 13' \
  -H 'sec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==' "$HUB_URL/socket?token=$TOKEN"      # 101

for path in /stats /links/abcdefghijkl; do
  printf '%-22s ' "$path"; curl -s -o /dev/null -w '%{http_code}\n' "$HUB_URL$path?token=$TOKEN"
done                                                                                          # all 401
for path in /query /overlay; do
  printf '%-22s ' "$path"; curl -s -o /dev/null -w '%{http_code}\n' -X POST -d '{}' "$HUB_URL$path?token=$TOKEN"
done                                                                                          # all 401

curl -s -D - -o /dev/null "$HUB_URL/events?token=garbage" | grep -iE '^(HTTP|access-control-allow-origin)'
# HTTP/… 401, access-control-allow-origin: *
```

Signed server requests succeed. Run from the site's project (where the package is installed):

```bash
PREVIEW_HUB_URL=$HUB_URL PREVIEW_HUB_SECRET=$PREVIEW_HUB_SECRET node --input-type=module -e "
import {remotePreviewHub} from 'sanity-plugin-visual-editor/server'
const {PREVIEW_HUB_URL: url, PREVIEW_HUB_SECRET: secret} = process.env
const hub = remotePreviewHub({url, secret})
console.log((await hub.fetch(url + '/stats')).status)                       // 200
console.log((await hub.fetch(url + '/links/abcdefghijkl')).status)          // 404 (503 = no PREVIEW_LINKS on the hub)
console.log((await remotePreviewHub({url, secret: 'wrong'}).fetch(url + '/stats')).status)   // 401
"
```

### B2. The Site's Socket Route Hands Out Hub URLs

```bash
curl -s -o /dev/null -w '%{http_code}\n' -H 'accept: application/json' "$BASE_URL/api/preview/socket"   # 403 (not in preview)
curl -s -H 'accept: application/json' -H "cookie: $PREVIEW_COOKIE" "$BASE_URL/api/preview/socket" | jq
```

- **Pass criteria (`200`, `cache-control` includes `no-store`):**
  - JSON `{socket, events, expiresAt}`.
  - `socket` starts with `wss://<hub host>/socket?token=` and `events` with `https://<hub host>/events?token=` (the hub's origin, not the site's).
  - `expiresAt` is ~10 minutes ahead (`($expiresAt / 1000) - now ≈ 600`).
- Next.js tabs use a live ticket instead of the cookie: copy the full `/api/preview/socket?ticket=…` URL from DevTools.

### B3. The Browser Connects to the Hub Directly

1. Open `${BASE_URL}/` in preview mode with DevTools → Network (filter: `socket`, then `WS`).
2. **Pass criteria:**
   - `GET ${BASE_URL}/api/preview/socket` (`accept: application/json`) → **200** JSON.
   - Then a WebSocket on the **hub's origin**: `wss://<hub host>/socket?token=…` → **101**. No WebSocket to the site's own origin is attempted when `direct` is set (Next `live()`, Hydrogen `<VisualEditor>` props).
   - Editing in the Studio (Check 4) opens a second hub socket for live edits (`GET /api/preview/live-edit/socket` → JSON, then `wss://<hub host>/socket?token=…`).
   - After ~10 minutes, the tab asks the site for fresh URLs before reconnecting; an expired token never loops on `401`.
3. If sockets are blocked (corporate proxy, CSP), the tab long-polls `https://<hub host>/events?token=…` instead (`200`, `access-control-allow-origin: *`).

### B4. Hub Stats Through the Site

While a preview tab is open, fetch `${BASE_URL}/api/preview/hub/stats` (with preview cookies, or with `?ticket=` on Next):

- **Pass criteria (`200 OK` JSON):** `mirror: true`, `entries > 0`, `upstream.Listener.error === ""`, and **`sockets >= 1`** (the tab's direct socket) or `polling >= 1` if sockets are blocked. A `401` here means the site's `PREVIEW_HUB_SECRET` doesn't match the hub's.

### B5. Short Links Kept by the Hub (`links: true`)

1. The hub worker's `wrangler.jsonc` binds a KV namespace as `PREVIEW_LINKS`; the site passes `links: true` and has no KV of its own.
2. Run Checks 5 and 6.
3. **Pass criteria:**
   - `POST /__visual-editor/share` → **200** (a `500` with `Preview hub links: HTTP 503` means the hub has no `PREVIEW_LINKS` binding).
   - The new key exists in the hub's namespace: `wrangler kv key list --binding PREVIEW_LINKS` (run in the hub worker's directory) lists it.
   - `GET $HUB_URL/links/<code>` unsigned → **401**; with `?token=$TOKEN` → **401** (B1). Only signed requests and bindings reach `/links/*`.
4. **Upgrading from `kvStore`:** after moving the storefront's existing `PREVIEW_LINKS` namespace to the hub worker and switching to `links: true`, open a `/p/<code>` link minted **before** the move.
   - **Pass:** it still redirects (`307`) into preview. Keys are unchanged.

### B6. Hydrogen / React Router (Oxygen)

Requires the server entry from the README (`visualEditor.handle` before React Router, `visualEditor.finalize(preview, response)` after).

1. **Enable route.** Open the Studio's Visual Editor (Check 2); Presentation calls `/api/preview-mode/enable?sanity-preview-secret=…`.
   - **Pass:** `307` with `location` set to the requested page and `set-cookie: __sanity_preview=…` (signed, `HttpOnly`), `cache-control: private, no-store`.

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' "$BASE_URL/api/preview-mode/enable?sanity-preview-secret=wrong"   # 401
   curl -s -D - -o /dev/null "$BASE_URL/api/preview-mode/disable?redirect=/" | grep -iE '^(HTTP|location|set-cookie)'
   # HTTP/… 307, location: /, set-cookie: __sanity_preview=; Max-Age=0 …
   ```

2. **No caching of drafts.**

   ```bash
   curl -s -D - -o /dev/null -H "cookie: $PREVIEW_COOKIE" "$BASE_URL/" | grep -iE '^(cache-control|vary|x-robots-tag)'
   # cache-control: private, no-store; vary: cookie; x-robots-tag: noindex
   curl -s -D - -o /dev/null "$BASE_URL/" | grep -i '^cache-control'
   # the storefront's normal public caching (no "private, no-store")
   ```

3. **Content Security Policy.** Check the `content-security-policy` response header on a preview page:
   - `connect-src` includes `wss://<hub host>` and `https://<hub host>`.
   - `frame-ancestors` includes the Studio's origin (e.g. `https://my-store.sanity.studio`).
   - **Pass:** zero `Refused to connect` / `Refused to frame` CSP errors in the console, both on the storefront tab and inside the Studio's Visual Editor.

   ```bash
   curl -s -D - -o /dev/null -H "cookie: $PREVIEW_COOKIE" "$BASE_URL/" | grep -i '^content-security-policy' | tr ';' '\n' | grep -E 'connect-src|frame-ancestors'
   ```

4. **Bar route.** Check 5 passes, and:

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' -H "cookie: $PREVIEW_COOKIE" "$BASE_URL/__visual-editor"   # 200
   curl -s -o /dev/null -w '%{http_code}\n' "$BASE_URL/__visual-editor"                                # 404
   ```

   - The bar page renders alone (no store header, footer or cart).
   - With flat file routes, the file is `app/routes/[__visual-editor].tsx` (a bare leading `_` makes a pathless layout and the route 404s).

5. **Loaders revalidate.** With a preview tab open, publish or live-edit a field (Check 4, then revert): the page updates without a reload.

### B7. Next.js on Vercel or Netlify

1. **No Worker entry.** The project has no `worker.ts` / OpenNext build; `hub: () => remotePreviewHub({...})` is set in `lib/visual-editor.ts`.
2. **`live()` returns a direct ticket.** In draft mode, inspect the props passed to the client component (or log `await visualEditor.live()` in a server component):
   - **Pass:** `{ticket: "…", direct: true}`. (`{ticket}` without `direct` means `hub` is a binding, not `remotePreviewHub`.)
3. **The tab asks first.** B3 passes: the first `/api/preview/socket?ticket=…` request is a plain `GET` returning JSON, followed by a `101` on the hub's origin. No failed same-origin WebSocket attempt precedes it.
4. **Functions stay short.** In the Vercel/Netlify function logs, no `/api/preview/*` invocation holds a connection: sockets and polls go to the hub. A long poll you route through your own function must pass `?timeout=` (5000–25000 ms) below the function's time limit.

---

## Common Failure Signatures

| Symptom                                                                                            | Likely Cause                                                                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/preview/live-edit/session` returns `204`, followed by `401 POST /api/preview/live-edit` | Server handler used `event.cookies.set(...)` on a direct `new Response(...)` instead of appending `Set-Cookie` headers directly on the `Response`.                                                               |
| `HTTP 503 Worker "...-preview-hub" not found`                                                      | Local `workers/preview-hub` (`wrangler dev`) is not running, or `PREVIEW_HUB` service binding name in `wrangler.jsonc` does not match.                                                                           |
| `polling: 0` and `sockets: 0` in `vite dev` / `next dev`                                           | Preview hub subscriber did not mount (`connectVisualEditor`), or WebSocket open-timeout is missing.                                                                                                              |
| `sockets: 0` on Cloudflare Worker (`wrangler dev` / prod)                                          | In SvelteKit: `visualEditor.handle` must run **before** other hooks that wrap responses. In Next.js: WebSocket upgrades must be intercepted in the OpenNext custom `worker.ts` before `openNextHandler.fetch()`. |
| `0` `[data-sanity]` elements in Check 3                                                            | Storefront components have not wired `{...sanityAttr(doc, path, { enabled: preview })}` yet, or `enabled` is `false`.                                                                                            |
| Cloudflare site gets `401` from the hub after `PREVIEW_HUB_SECRET` was added                       | The site's service binding still points at the default entry point. Add `"entrypoint": "PreviewHubBinding"` (A5).                                                                                                |
| Remote site: every hub read fails with `401`                                                       | `PREVIEW_HUB_SECRET` differs between the site and the hub, or the site's clock is more than ~60 s off.                                                                                                           |
| `GET /api/preview/socket` returns `426` on Oxygen / Vercel / Netlify                               | `hub` is not `remotePreviewHub(...)`, so the site has no direct URLs to hand out.                                                                                                                                |
| Browser WebSocket to `wss://<hub>` blocked, console shows `Refused to connect`                     | Hydrogen's CSP lacks the hub in `connectSrc` (B6.3).                                                                                                                                                             |
| Studio shows a blank preview frame, console shows `Refused to frame`                               | CSP lacks the Studio's origin in `frameAncestors` (B6.3).                                                                                                                                                        |
| Drafts visible to logged-out visitors on Oxygen                                                    | The server entry doesn't return `visualEditor.finalize(preview, response)`, so preview responses aren't `private, no-store`.                                                                                     |
| `/__visual-editor` 404s in preview on Hydrogen                                                     | The route file is named `__visual-editor.tsx` under flat routes; rename it `[__visual-editor].tsx`.                                                                                                              |
| Share fails with `Preview hub links: HTTP 503`                                                     | `links: true` but the hub worker has no `PREVIEW_LINKS` KV binding (B5).                                                                                                                                         |
| Old `/p/<code>` links 404 after switching to `links: true`                                         | The hub was bound to a **new** KV namespace. Bind the storefront's existing `PREVIEW_LINKS` namespace id instead.                                                                                                |
