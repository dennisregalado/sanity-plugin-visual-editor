import {visualEditor} from '$lib/server/visual-editor'

import type {PageServerLoad} from './$types'

export type Homepage = {
  _id: string
  _type: 'homepage'
  heading?: string
  sections?: {_key: string; title?: string}[]
}

const QUERY = `*[_type == "homepage"][0]{_id, _type, heading, sections[]{_key, title}}`

export const load: PageServerLoad = async (event) => {
  // In preview: drafts in the bar's perspective, through the hub (unsaved Studio edits included).
  // `locals.sanity.client` reads them from Sanity when there is no hub.
  const hub = visualEditor.hub(event)
  const pageDoc = hub
    ? await hub.query<Homepage | null>(QUERY)
    : await event.locals.sanity.client.fetch<Homepage | null>(QUERY)
  return {pageDoc}
}
