---
'sanity-plugin-visual-editor': minor
---

The Visual Editor stays cheap while the Studio keeps it mounted behind another tool (Sanity's `reactActivityMode`, on by default since sanity 7.1), and switching back stays instant:

- **Exit** goes back to the default tool as the editor left it, as the navbar's tool links do. It used to go to the workspace's root, so the Structure tool dropped the panes it kept (a page preview in them reloaded) and built them again.
- **The framed page lets its live connection go while hidden.** The tool tells its frame when it is hidden or shown (a new `sanity-visual-editor:visibility` message). Hidden for a minute, the page closes its socket (or stops polling) and keeps its cursor; shown again, it reconnects from there, so changes made meanwhile still arrive. A page in a background tab does the same. `subscribePreviewEvents` takes `pauseWhenHidden` (ms, or `false` to keep following) and `hidden` (an embedder's signal, see `createHiddenSignal`); `mountPreviewBarFrame` takes `onVisibilityChange`. `connectVisualEditor` and the Next.js `PreviewBarHost` wire them up.
- **The Studio's live-edit socket closes a minute after the last document form closes** (or hides), instead of staying open and pinging for the rest of the session. The next form opens it again.
- Shown again, the tool no longer starts over: the frame stays on the page it was on.
