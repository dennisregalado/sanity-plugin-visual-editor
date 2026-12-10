import {env} from 'cloudflare:workers'
import {createReactRouterVisualEditor} from 'sanity-plugin-visual-editor/react-router'
import {kvStore} from 'sanity-plugin-visual-editor/server'

import {MAIN_DOCUMENTS, routes, types} from './routes'
import {client, token} from './sanity.server'

export const visualEditor = createReactRouterVisualEditor({
  client: client.withConfig({token}), // reads drafts in preview, checks the Studio's secret
  publishedClient: () => client, // outside preview: published, from the CDN
  brand: {title: 'My Store'},
  studioPath: '/studio',
  // visualEditorTool: 'editor', // only if `visualEditor({name: 'editor'})` renamed the tool
  pageDocuments: MAIN_DOCUMENTS, // the Studio's `resolve.mainDocuments`
  search: {routes, types},
  links: {store: () => kvStore(env.PREVIEW_LINKS)},
  // Any long random string. Signs the editor and link sessions (the preview cookies) and live edits.
  secret: () => env.VISUAL_EDITOR_SECRET,
  hub: () => env.PREVIEW_HUB,
  hubSecret: () => env.PREVIEW_HUB_SECRET, // the hub Worker's PREVIEW_HUB_SECRET
  // The Studio's `previewMode.enable` is `/api/preview-mode/enable` (`previewModePath`).
})
