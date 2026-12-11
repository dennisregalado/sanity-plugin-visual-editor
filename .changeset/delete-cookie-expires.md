---
'sanity-plugin-visual-editor': patch
---

Exiting preview on Next.js now deletes the perspective cookie. The server deleted it with `Max-Age=0`, which Next.js drops when it rewrites a route handler's `Set-Cookie` headers, so an empty session cookie stayed behind (harmless: it reads as Drafts). Cookie deletions now also carry `Expires=Thu, 01 Jan 1970 00:00:00 GMT`. Found by the new browser tests. No visual changes.
