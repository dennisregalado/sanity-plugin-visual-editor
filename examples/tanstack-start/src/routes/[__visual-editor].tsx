// `/__visual-editor`, the bar's own page (the brackets keep the leading underscores in the path).
// The storefront frames it over itself in preview; outside preview it is a 404.
import {createFileRoute} from '@tanstack/react-router'
import {PreviewBarFrame} from 'sanity-plugin-visual-editor/react'

import {getPreviewBar} from '../lib/sanity.functions'

export const Route = createFileRoute('/__visual-editor')({
  loader: () => getPreviewBar(),
  component: PreviewBarPage,
})

// The data carries the server config, so no options are needed.
function PreviewBarPage() {
  return <PreviewBarFrame data={Route.useLoaderData()} />
}
