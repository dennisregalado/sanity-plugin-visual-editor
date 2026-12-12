import {createFileRoute} from '@tanstack/react-router'
import {createSanityAttr} from 'sanity-plugin-visual-editor'

import {getPage} from '../../../lib/sanity.functions'

export const Route = createFileRoute('/_site/pages/$slug')({
  // The router's signal: a reload it drops stops waiting for its answer.
  loader: ({params, abortController}) =>
    getPage({data: params.slug, signal: abortController.signal}),
  component: PageRoute,
})

function PageRoute() {
  const {pageDoc, preview} = Route.useLoaderData()
  const attr = createSanityAttr(pageDoc, {enabled: preview})

  return <h1 {...attr('title')}>{pageDoc.title}</h1>
}
