---
'sanity-plugin-visual-editor': patch
---

A document's location link moves the Visual Editor to its page when the Studio kept the tool mounted from an earlier visit. With Sanity's `reactActivityMode`, the tool read `?preview=` only when it first mounted, so after Exit a second document's link changed the URL but left the preview, its page pill and the document pane on the first page. The tool now follows a `?preview=` it didn't write itself, which also makes the browser's back and forward move the preview.
