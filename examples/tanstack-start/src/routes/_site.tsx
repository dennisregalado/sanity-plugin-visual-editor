import {createFileRoute, ErrorComponent, Link, Outlet} from '@tanstack/react-router'
import type {ReactNode} from 'react'

// Site chrome lives in this pathless layout, so the bar's own page (`/__visual-editor`) stays bare.
// Its error boundary keeps a page's errors under the root layout, so the bar stays up (to switch
// perspective or exit) when a page fails, as on SvelteKit.
export const Route = createFileRoute('/_site')({
  component: SiteLayout,
  errorComponent: ({error}) => (
    <SiteChrome>
      <ErrorComponent error={error} />
    </SiteChrome>
  ),
})

function SiteLayout() {
  return (
    <SiteChrome>
      <Outlet />
    </SiteChrome>
  )
}

function SiteChrome({children}: {children: ReactNode}) {
  return (
    <>
      <header>
        <Link to="/">My Store</Link>
      </header>
      <main>{children}</main>
    </>
  )
}
