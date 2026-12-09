---
'sanity-plugin-visual-editor': patch
---

Preview hub: keep a projected object that has a `_type` when none of the projected fields exist, as Sanity does. The link picker's empty `anchor: {_type: "anchor"}` evaluated to `null` locally, so queries that read it (a site's header and footer) never passed verification and every edit waited ~1 s for the refetch instead of ~50 ms.
