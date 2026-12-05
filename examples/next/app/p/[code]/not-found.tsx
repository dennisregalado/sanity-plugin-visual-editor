import {PreviewLinkErrorFrame} from 'sanity-plugin-visual-editor/next/client'

import {brand} from '@/lib/visual-editor'

export default function NotFound() {
  return <PreviewLinkErrorFrame brand={brand} expired />
}
