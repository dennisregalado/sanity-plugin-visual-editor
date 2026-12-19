---
'sanity-plugin-visual-editor': minor
---

Visual Editor on phones, and a flash when the inspector turns on.

- Bar: narrower than 540px, the row keeps Exit, "…", the perspective, go-to-page, the inspector and Edit. The page picker becomes a search button, "Create new document" and Share move into "…", the viewport menu is hidden (the frame is already a phone's width), and a long perspective title truncates instead of pushing Edit off screen. Wider bars are unchanged.
- Click-to-edit: when the editor turns the inspector on (its button or ⌘⇧I), every editable element on screen is outlined for about a second, so it's clear what can be clicked. Not on page loads while it stays on. The `inspector` message gains an optional `flash`, and `mountClickToEdit`'s handle a `flash()` method.
