import {draftMode} from 'next/headers'
import {sanityAttr} from 'sanity-plugin-visual-editor'

import {fetchSanity} from '@/lib/fetch'

type Homepage = {
  _id: string
  _type: 'homepage'
  heading?: string
  sections?: {_key: string; title?: string}[]
}

const QUERY = `*[_type == "homepage"][0]{_id, _type, heading, sections[]{_key, title}}`

export default async function Home() {
  const preview = (await draftMode()).isEnabled
  const {data} = await fetchSanity({query: QUERY})
  const pageDoc = data as Homepage | null
  if (!pageDoc) return <h1>No homepage yet</h1>

  return (
    <>
      <h1 {...sanityAttr(pageDoc, 'heading', {enabled: preview})}>{pageDoc.heading}</h1>
      {pageDoc.sections?.map((section) => (
        <section
          key={section._key}
          {...sanityAttr(pageDoc, ['sections', {_key: section._key}, 'title'], {enabled: preview})}
        >
          {section.title}
        </section>
      ))}
    </>
  )
}
