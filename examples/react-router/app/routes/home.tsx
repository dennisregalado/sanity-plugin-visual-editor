import {sanityAttr} from 'sanity-plugin-visual-editor'

import {fetchSanity} from '~/lib/fetch.server'
import {usePreview} from '~/root'

import type {Route} from './+types/home'

export type Homepage = {
  _id: string
  _type: 'homepage'
  heading?: string
  sections?: {_key: string; title?: string}[]
}

const QUERY = `*[_type == "homepage"][0]{_id, _type, heading, sections[]{_key, title}}`

export async function loader(args: Route.LoaderArgs) {
  // Drafts, in the bar's perspective, while preview is on.
  return {pageDoc: await fetchSanity<Homepage | null>(args, QUERY)}
}

export default function Home({loaderData: {pageDoc}}: Route.ComponentProps) {
  const preview = usePreview()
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
