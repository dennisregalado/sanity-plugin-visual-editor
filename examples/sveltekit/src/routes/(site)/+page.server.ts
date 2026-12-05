import type {PageServerLoad} from './$types'

export type Homepage = {
  _id: string
  _type: 'homepage'
  heading?: string
  sections?: {_key: string; title?: string}[]
}

const QUERY = `*[_type == "homepage"][0]{_id, _type, heading, sections[]{_key, title}}`

export const load: PageServerLoad = async ({locals}) => {
  // `locals.sanity.client` reads drafts, in the bar's perspective, while preview is on.
  const pageDoc = await locals.sanity.client.fetch<Homepage | null>(QUERY)
  return {pageDoc}
}
