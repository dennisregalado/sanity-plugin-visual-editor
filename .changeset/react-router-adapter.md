---
'sanity-plugin-visual-editor': minor
---

React Router (v7, framework mode) adapter: `sanity-plugin-visual-editor/react-router` (`createReactRouterVisualEditor`) and `/react-router/client` (`<VisualEditor>`, `<PreviewBarFrame>`), with a buildable Cloudflare Workers example in `examples/react-router`. It is held to the same conformance tests as the other adapters, and the bar renders the same.

It is a thin wrapper over the pieces TanStack Start uses: `createVisualEditorHandler` (`/server`) in React Router's loader shapes (`preview(args)`, and `loadBar(args)`, which throws a 404 outside preview), and `/react`'s `VisualEditorHost` and `PreviewBarFrame` wired to React Router's revalidation and navigation.

`createVisualEditorHandler` gains `finalize(request, response)`, which marks pages rendered in preview `private, no-store` so shared caches never keep drafts; it now verifies a request's cookies once however many loaders read them, and without a `secret` a short link renders the "couldn't be opened" page instead of failing. `VisualEditorHost` gains `onLiveChange`.
