import {env} from 'cloudflare:workers'
import {createReactRouterVisualEditor} from 'sanity-plugin-visual-editor/react-router'
import {kvStore} from 'sanity-plugin-visual-editor/server'

import {MAIN_DOCUMENTS, routes, types} from './routes'
import {client, token} from './sanity.server'

export const visualEditor = createReactRouterVisualEditor({
  client: client.withConfig({token}),
  brand: {title: 'My Store'},
  studioPath: '/studio',
  // visualEditorTool: 'editor', // only if `visualEditor({name: 'editor'})` renamed the tool
  pageDocuments: MAIN_DOCUMENTS, // the Studio's `resolve.mainDocuments`
  search: {routes, types},
  links: {store: () => kvStore(env.PREVIEW_LINKS)},
  // Any long random string. Signs editor sessions, short-link sessions, live tickets and live edits.
  secret: () => env.VISUAL_EDITOR_SECRET,
  hub: () => env.PREVIEW_HUB,
  hubSecret: () => env.PREVIEW_HUB_SECRET, // the hub Worker's PREVIEW_HUB_SECRET
  // enablePath: '/preview/enable', // the Studio's `previewMode.enable` (this is the default)
})
