---
'sanity-plugin-visual-editor': minor
---

TanStack Start support, through two framework-neutral additions that any framework without a preview mode of its own can use (no TanStack-specific entry is needed):

- `createVisualEditorHandler` (`sanity-plugin-visual-editor/server`): the whole server as one `fetch` for the app's server entry (short links, the bar's endpoints, preview mode on and off, the preview hub's routes and WebSocket upgrades), plus `preview(request)` for loaders (the client and hub to read with) and `loadBar(request)`. Preview mode is the plugin's own signed cookies: the editor session, set by `<previewModePath>/enable` (the Studio's `previewMode.enable`, default `/api/preview-mode/enable`) after `validatePreviewUrl`, and the link session a `/p/<code>` link leaves. Only an editor session can mint short links; bar endpoints keep the same-origin checks.
- `sanity-plugin-visual-editor/react`: `VisualEditorHost` (`connectVisualEditor` as a component, for any router) and `PreviewBarFrame` for the bar's page. The frame imports the bar through a private `package.json` `imports` entry (`#visual-editor-bar`) that resolves to a stub under `workerd`, `worker` and `node`, so the bar, Sanity UI and the Studio stay out of server builds even where Workers match `browser`.

New example: `examples/tanstack-start` on Cloudflare Workers (Worker upload about 1.37 MiB, 325 KiB gzipped). No change to existing APIs or to the bar. No visual changes.
