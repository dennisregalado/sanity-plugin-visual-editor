---
'sanity-plugin-visual-editor': minor
---

The preview bar shows a lost connection to the preview hub on the bar itself instead of in a toast, which the bar's frame clipped: the bar turns to the critical tone, an error icon explains it, and the toast's progress strip runs along the bar's outer edge while it reconnects. A screen reader hears the change, and "Live updates restored" when it comes back.

The perspective switcher, the market switcher and the page picker now match the Studio's own releases control (sanity 7.1) in size, spacing, tooltips and the width animation when the label changes. The avatar opens the releases tool ("View scheduling") and a release's title opens that release. The perspective menu follows the Studio's too: a section per release type, the stack line in the row's colours, the hide-release eye on hover for every unlocked release in the stack, a lock on scheduled releases, and "Nothing matches" while filtering.

A guest on a shared link sees the perspective as the document pane's version chip: bordered, in the perspective's tone, tinted on hover. A release's chip shows the Studio's tooltip ("As soon as possible", "Intended for …") and opens that release in the Studio; Published and Draft open the page's document in the Studio, with the pane's tooltips: when it was published (or "Not published") and when its draft was edited (or "No edits"), from new `published` and `draft` timestamps in `<basePath>/document`.

The page an expired or unknown short link opens matches the Studio's error card in sanity 7.1: its text sits on 19.5px lines trimmed to the letters, so the title, message and button sit as close together as in the Studio, with sanity 7.1's dark-mode text colours.
