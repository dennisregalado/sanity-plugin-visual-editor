import {createFileRoute} from '@tanstack/react-router'
import {sanityAttr} from 'sanity-plugin-visual-editor'

import {getHomepage} from '../../lib/sanity.functions'

export const Route = createFileRoute('/_site/')({
  // Reads drafts, in the bar's perspective, while preview is on.
  loader: ({abortController}) => getHomepage({signal: abortController.signal}),
  component: Home,
})

function Home() {
  const {data: pageDoc, preview} = Route.useLoaderData()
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
