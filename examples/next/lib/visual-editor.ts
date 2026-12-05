import {getCloudflareContext} from '@opennextjs/cloudflare'
import {createNextVisualEditor} from 'sanity-plugin-visual-editor/next'
import {kvStore, type PreviewBarBrand} from 'sanity-plugin-visual-editor/server'

import {MAIN_DOCUMENTS} from './routes'
import {client, token} from './sanity'

const env = () => getCloudflareContext().env

/** The README's `brand`, shared with the expired-link pages. */
export const brand: PreviewBarBrand = {title: 'My Store'}

export const visualEditor = createNextVisualEditor({
  client: client.withConfig({token}),
  brand,
  // visualEditorTool: 'editor', // only if `visualEditor({name: 'editor'})` renamed the tool
  pageDocuments: MAIN_DOCUMENTS, // the Studio's `resolve.mainDocuments`
  links: {store: () => kvStore(env().PREVIEW_LINKS)},
  // Any long random string. Signs live tickets, live edits and the editor session.
  secret: () => process.env.VISUAL_EDITOR_SECRET ?? '',
  hub: () => env().PREVIEW_HUB,
  hubSecret: () => env().PREVIEW_HUB_SECRET,
})
