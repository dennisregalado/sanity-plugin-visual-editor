import {PreviewLinkErrorFrame} from 'sanity-plugin-visual-editor/next/client'

import {brand, visualEditor} from '@/lib/visual-editor'

export default async function Page({params}: {params: Promise<{code: string}>}) {
  // Redirects a live link to `/__visual-editor/open/<code>`; `notFound()` for an expired one.
  await visualEditor.checkLink((await params).code)
  // The link store couldn't be read.
  return <PreviewLinkErrorFrame brand={brand} expired={false} />
}
