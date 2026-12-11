import {error} from '@sveltejs/kit'
import {visualEditor} from '$lib/server/visual-editor'

import type {PageServerLoad} from './$types'

export type Page = {_id: string; _type: 'page'; title?: string}

const QUERY = `*[_type == "page" && slug.current == $slug][0]{_id, _type, title}`

export const load: PageServerLoad = async (event) => {
  const params = {slug: event.params.slug}
  // In preview, through the hub (unsaved Studio edits included); else from Sanity.
  const hub = visualEditor.hub(event)
  const pageDoc = hub
    ? await hub.query<Page | null>(QUERY, params)
    : await event.locals.sanity.client.fetch<Page | null>(QUERY, params)
  if (!pageDoc) error(404, 'Not found')
  return {pageDoc}
}
