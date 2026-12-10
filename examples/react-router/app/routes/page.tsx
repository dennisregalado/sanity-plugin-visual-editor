import {data} from 'react-router'
import {createSanityAttr} from 'sanity-plugin-visual-editor'

import {fetchSanity} from '~/lib/fetch.server'
import {usePreview} from '~/root'

import type {Route} from './+types/page'

export type Page = {_id: string; _type: 'page'; title?: string}

const QUERY = `*[_type == "page" && slug.current == $slug][0]{_id, _type, title}`

export async function loader(args: Route.LoaderArgs) {
  const pageDoc = await fetchSanity<Page | null>(args, QUERY, {
    slug: args.params.slug,
  })
  if (!pageDoc) throw data('Not found', {status: 404})
  return {pageDoc}
}

export default function PageRoute({loaderData: {pageDoc}}: Route.ComponentProps) {
  const attr = createSanityAttr(pageDoc, {enabled: usePreview()})
  return <h1 {...attr('title')}>{pageDoc.title}</h1>
}
