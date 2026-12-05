import {draftMode} from 'next/headers'
import {notFound} from 'next/navigation'
import {createSanityAttr} from 'sanity-plugin-visual-editor'

import {fetchSanity} from '@/lib/fetch'

type Page = {_id: string; _type: 'page'; title?: string}

const QUERY = `*[_type == "page" && slug.current == $slug][0]{_id, _type, title}`

export default async function PageRoute({params}: {params: Promise<{slug: string}>}) {
  const {slug} = await params
  const {data} = await fetchSanity({query: QUERY, params: {slug}})
  const pageDoc = data as Page | null
  if (!pageDoc) notFound()
  const attr = createSanityAttr(pageDoc, {enabled: (await draftMode()).isEnabled})

  return <h1 {...attr('title')}>{pageDoc.title}</h1>
}
