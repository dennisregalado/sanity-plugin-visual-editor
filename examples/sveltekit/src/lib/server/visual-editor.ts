import {env} from 'cloudflare:workers'
import {SANITY_PREVIEW_SECRET} from '$app/env/private'
import {serverClient} from '$sanity/client.server'
import {kvStore, type PreviewHubFetcher} from 'sanity-plugin-visual-editor/server'
import {createSvelteKitVisualEditor} from 'sanity-plugin-visual-editor/sveltekit'

import {MAIN_DOCUMENTS, routes, types} from '$lib/routes'

export const visualEditor = createSvelteKitVisualEditor({
  secret: () => SANITY_PREVIEW_SECRET,
  client: serverClient,
  brand: {title: 'My Store'},
  studioPath: '/studio',
  // visualEditorTool: 'editor', // only if `visualEditor({name: 'editor'})` renamed the tool
  pageDocuments: MAIN_DOCUMENTS,
  search: {routes, types},
  links: {store: () => kvStore(env.PREVIEW_LINKS)},
  hub: () => env.PREVIEW_HUB as PreviewHubFetcher | undefined,
  // Optional: customize expired / unavailable `/p/<code>` HTML screens
  // renderLinkError: ({expired, brand}) => `<html>...</html>`,
})
