import type {ReactNode} from 'react'

// The example builds without network access to Sanity, so its pages render per request rather
// than being prerendered with published content at build time.
export const dynamic = 'force-dynamic'

// Site chrome lives in this group, so the bar's own page (`/__visual-editor`) stays bare.
export default function SiteLayout({children}: {children: ReactNode}) {
  return (
    <>
      <header>
        <a href="/">My Store</a>
      </header>
      <main>{children}</main>
    </>
  )
}
