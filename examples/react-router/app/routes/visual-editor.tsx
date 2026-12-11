import {PreviewBarFrame} from 'sanity-plugin-visual-editor/react-router/client'

import {visualEditor} from '~/lib/visual-editor.server'

import type {Route} from './+types/visual-editor'

// The bar's data, or a 404 outside preview. It carries the server config, so no options are needed.
export const loader = visualEditor.loadBar

export const meta: Route.MetaFunction = () => [{name: 'robots', content: 'noindex'}]

export default function VisualEditorBar({loaderData}: Route.ComponentProps) {
  return <PreviewBarFrame data={loaderData} />
}
