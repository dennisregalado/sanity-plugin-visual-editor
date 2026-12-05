import {PreviewBarFrame} from 'sanity-plugin-visual-editor/next/client'

import {visualEditor} from '@/lib/visual-editor'

// The data carries the server config, so no options are needed.
export default async function Page() {
  return <PreviewBarFrame data={await visualEditor.loadBar()} />
}
