---
'sanity-plugin-visual-editor': minor
---

Preview hub: restart warm. The hub saves its mirror of the dataset to Durable Object storage, so an instance that starts after an eviction or a deploy reads the save back, asks Sanity for every document's `_rev` (one small query) and fetches only what changed, instead of downloading every document again. With 10,000 documents (12 MB), a restart downloads 0.3 MB instead of 12 MB.

- Only documents are saved, never query results. A page's first read after a restart still comes from Sanity. A saved document is used only after its `_rev` matched Sanity's, and a second check a few seconds after `/listen` connects catches a write that landed in between. Tabs connected before the restart still get a `reset`.
- Writes are batched every 2 s (one row per changed document) and sent unconfirmed, so tab updates are never held behind them. If storage fails, the hub carries on from memory. A save is dropped when it changes format, belongs to another dataset or configuration, goes over `PREVIEW_HUB_MIRROR_MAX_BYTES`, or goes unused for 7 days (an alarm).
- On by default. `PREVIEW_HUB_PERSIST: "off"` turns it off. Storage writes are billed: see the README.
- Hub instances are now named by perspective alone (`drafts`) rather than per deployed version, so a deploy finds the save. Keep `code_update_strategy: immediate` so a deploy restarts the hub on the new code at once. With persistence off, instances are named per version, as before.
- Hubs deployed with `new_sqlite_classes`, as the README shows, need no new migration. Key-value-backed classes work too, with documents over 128 KiB left unsaved.
- `/stats` adds `persistence` (restored, catch-up counts, restore time, rows read and written) and `startup` (time to first result and to a loaded mirror).
- `/listen` mutations that arrive while the mirror loads are applied after the load, newest first, instead of dropped.

No change to the bar, the Studio tool, the adapters or the wire protocol. No visual changes.
