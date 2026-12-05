import {error} from '@sveltejs/kit'
import type {PageServerLoad} from './$types'

export type Page = {_id: string; _type: 'page'; title?: string}

const QUERY = `*[_type == "page" && slug.current == $slug][0]{_id, _type, title}`

export const load: PageServerLoad = async ({locals, params}) => {
  const pageDoc = await locals.sanity.client.fetch<Page | null>(QUERY, {slug: params.slug})
  if (!pageDoc) error(404, 'Not found')
  return {pageDoc}
}
