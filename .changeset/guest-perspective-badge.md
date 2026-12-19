---
'sanity-plugin-visual-editor': minor
---

Preview bar: guests on a shared `/p/<code>` link see what they were sent, and nothing they can't use. Until now a link's recipient got the editor's controls: a share menu that could never make a link (the server refuses guests, so it showed "QR code will appear here" and a disabled "Copy preview link" for good), and a perspective switcher that let them leave the perspective the link was shared in and listed every active release.

- **Perspective badge.** A guest's bar shows the perspective as the switcher's pill without its menu ("Drafts", "Published" or the release's title, with its icon), and keeps the perspective's tone, so the bar still says what they're looking at.
- **No share menu** for guests.
- **Enforced on the server.** `POST <basePath>/perspective` answers `403` for a link session, as `share` already did. `loadBar` sends `guest: true` and, for a guest, only the release the perspective is on (for the badge and the tone) and no sharing state.
- **An editor session wins.** A browser that holds both an editor session and a link session is an editor's, on every adapter (on Next.js, a link session used to block sharing for such an editor).

Editors see no change: same switcher, same share menu, same pixels. `PreviewBarData` has a new optional `guest`; data from an older server (without it) renders the editor's bar.
