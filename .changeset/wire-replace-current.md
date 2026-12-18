---
'sanity-plugin-visual-editor': patch
---

Visual Editor tool: `replaceCurrent` on the page's document now moves the preview to the new document's page, and a request without a `type` works. 2.3.0 built the handler but never gave it to the document pane, so `replaceCurrent({id})` only warned ("needs a document type here") and swaps with a type stayed in the pane.
