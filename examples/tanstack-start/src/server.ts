// The Worker's entry (TanStack Start picks up `src/server.ts`). The Visual Editor answers its
// routes ahead of the app: short links, the bar's endpoints, preview mode on and off, and the
// preview hub's routes, WebSocket upgrades included. Everything else goes to TanStack Start.
import handler, {createServerEntry} from '@tanstack/react-start/server-entry'

import {visualEditor} from './lib/visual-editor.server'

export default createServerEntry({
  async fetch(request, opts) {
    const handled = await visualEditor.fetch(request)
    if (handled) return handled
    // Pages rendered in preview carry drafts: `finalize` marks them `private, no-store`.
    return visualEditor.finalize(request, await handler.fetch(request, opts))
  },
})
