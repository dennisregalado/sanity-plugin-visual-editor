---
'sanity-plugin-visual-editor': minor
---

Visual Editor: the document pane supports `usePaneRouter().replaceCurrent({id, type?, params?})`, so plugins that swap the open document (such as a document language picker registered with `document.unstable_languageFilter`) work as they do in the Structure tool. Until now the call did nothing.

- **The page's document:** the preview goes to the new document's first page from `resolve.locations` (resolved as the "Used on N pages" banner does), and the pane follows the page there, so the preview and the pane stay in step. A document without a location is swapped in place.
- **Any other document** (a reference opened on top, a document opened from the bar): swapped in place, and the preview stays.
- **`routerPanesState`** now has the Structure tool's shape, one group per document in the pane (`[[{id, params}], …]`), with `groupIndex` and `siblingIndex` pointing at the shown one, so a pane can tell it was opened by document ID.
- **`useVisualEditorNavigate()`** (new, from `/studio`): moves the preview to a path from a component in the tool, and the Studio's `?preview=` with it, as Presentation's `usePresentationNavigate`. `null` outside the tool.

No visual changes.
