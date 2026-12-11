// The site Worker's entry (`main` in `wrangler.jsonc`). The Visual Editor's routes are answered
// here, ahead of React Router, so the hub's WebSocket `101`s never go through its handler.
import {createRequestHandler} from 'react-router'

import {visualEditor} from '../app/lib/visual-editor.server'

declare module 'react-router' {
  export interface AppLoadContext {
    cloudflare: {env: Env; ctx: ExecutionContext}
  }
}

const requestHandler = createRequestHandler(
  () => import('virtual:react-router/server-build'),
  import.meta.env.MODE,
)

export default {
  async fetch(request, env, ctx) {
    // `/api/preview-mode/*`, `/p/<code>`, `/__visual-editor/*` and `/api/preview/*`.
    const handled = await visualEditor.fetch(request)
    if (handled) return handled
    // Pages rendered in preview carry drafts: `finalize` keeps them out of shared caches.
    return visualEditor.finalize(request, await requestHandler(request, {cloudflare: {env, ctx}}))
  },
} satisfies ExportedHandler<Env>
