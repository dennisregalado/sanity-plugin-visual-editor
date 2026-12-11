import {createFileRoute} from '@tanstack/react-router'
import {createSanityAttr} from 'sanity-plugin-visual-editor'

import {getPage} from '../../../lib/sanity.functions'

export const Route = createFileRoute('/_site/pages/$slug')({
  loader: ({params}) => getPage({data: params.slug}),
  component: PageRoute,
})

function PageRoute() {
  const {pageDoc, preview} = Route.useLoaderData()
  const attr = createSanityAttr(pageDoc, {enabled: preview})

  return <h1 {...attr('title')}>{pageDoc.title}</h1>
}
