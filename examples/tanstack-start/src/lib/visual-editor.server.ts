import {createClient} from '@sanity/client'
import {env} from 'cloudflare:workers'
import {createVisualEditorHandler, kvStore} from 'sanity-plugin-visual-editor/server'

import {MAIN_DOCUMENTS, routes, types} from './routes'

/** The server's Sanity client: it holds the read token, so it never reaches the browser. */
const serverClient = createClient({
  projectId: env.SANITY_PROJECT_ID,
  dataset: env.SANITY_DATASET,
  apiVersion: '2025-02-19',
  useCdn: true,
  token: env.SANITY_API_READ_TOKEN,
  // Only the browser tests (`e2e/`) set this, to reach their local mock of the Sanity API.
  ...(env.SANITY_API_HOST ? {apiHost: env.SANITY_API_HOST, useProjectHostname: false} : {}),
})

export const visualEditor = createVisualEditorHandler({
  client: serverClient,
  // Signs the editor and link sessions (the preview cookies) and live edits. Any long random
  // string; without it preview can't turn on.
  secret: () => env.VISUAL_EDITOR_SECRET,
  brand: {title: 'My Store'},
  studioPath: '/studio',
  // visualEditorTool: 'editor', // only if `visualEditor({name: 'editor'})` renamed the tool
  pageDocuments: MAIN_DOCUMENTS,
  search: {routes, types},
  links: {store: () => kvStore(env.PREVIEW_LINKS)},
  hub: () => env.PREVIEW_HUB,
  hubSecret: () => env.PREVIEW_HUB_SECRET, // the hub Worker's PREVIEW_HUB_SECRET
  // The Studio's `previewMode.enable` is `/api/preview-mode/enable` (`previewModePath`).
  // Optional: customize expired / unavailable `/p/<code>` HTML screens
  // renderLinkError: ({expired, brand}) => `<html>...</html>`,
})

/**
 * A page's query, read for this request: through the preview hub in preview (unsaved Studio edits
 * included), else from Sanity in the bar's perspective, or published outside preview.
 */
export async function fetchSanity<T>(
  request: Request,
  query: string,
  params: Record<string, unknown> = {},
) {
  const {previewEnabled, client, hub} = await visualEditor.preview(request)
  const data = hub ? await hub.query<T>(query, params) : await client.fetch<T>(query, params)
  return {data, preview: previewEnabled}
}
