// The Worker's entry (TanStack Start picks up `src/server.ts`). The Visual Editor answers its
// routes ahead of the app: short links, the bar's endpoints, preview mode on and off, and the
// preview hub's routes, WebSocket upgrades included. Everything else goes to TanStack Start.
import handler, {createServerEntry} from '@tanstack/react-start/server-entry'

import {visualEditor} from './lib/visual-editor.server'

export default createServerEntry({
  async fetch(request, opts) {
    return (await visualEditor.fetch(request)) ?? handler.fetch(request, opts)
  },
})
