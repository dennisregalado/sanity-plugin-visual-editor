---
'sanity-plugin-visual-editor': patch
---

Preview hub: the first edit after the hub starts shows as fast as later ones. A query is evaluated from the hub's mirror only once its local result has matched Sanity's; until now that check waited for reads to pause and was put off while an editor typed, so the first keystrokes after a cold start, an eviction or a deploy showed only after the Studio's autosave and the Live Content API refetch (~2.1 s instead of ~30 ms in the benchmark). And when the check finally ran, it could compare the mirror with a Sanity result older than a save the mirror already had, distrust the query, and keep the page on the slow path for minutes.

Now the check compares Sanity's result with the mirror's saved documents (without unsaved edits), so it runs while an editor types; it runs at once when an edit arrives for a query not checked yet, and the edit shows as soon as the query passes; it gives no verdict while the mirror holds a save Sanity's result may predate, waiting for a newer result instead; and the Studio opening a document starts the hub's mirror load. A local result is still used only after it matched Sanity's. No configuration and no API changes.
