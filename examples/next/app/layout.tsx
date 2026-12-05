import {draftMode} from 'next/headers'
import type {ReactNode} from 'react'
import {PreviewBarHost} from 'sanity-plugin-visual-editor/next/client'

import {SanityLive} from '@/lib/sanity'
import {visualEditor} from '@/lib/visual-editor'

export default async function RootLayout({children}: {children: ReactNode}) {
  const isDraft = (await draftMode()).isEnabled
  const live = isDraft ? await visualEditor.live() : null // a signed ticket for this page's hub

  return (
    <html lang="en">
      <body>
        {children}
        {isDraft && <PreviewBarHost live={live} />}
        {/* no hub: refresh after each save */}
        {isDraft && !live && <SanityLive includeDrafts />}
      </body>
    </html>
  )
}
