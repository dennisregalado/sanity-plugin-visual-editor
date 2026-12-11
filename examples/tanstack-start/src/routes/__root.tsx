import {
  createRootRoute,
  HeadContent,
  Outlet,
  Scripts,
  useLocation,
  useRouter,
} from '@tanstack/react-router'
import type {ReactNode} from 'react'
import {VisualEditorHost} from 'sanity-plugin-visual-editor/react'

import {getPreview} from '../lib/sanity.functions'

export const Route = createRootRoute({
  head: () => ({
    meta: [
      {charSet: 'utf-8'},
      {name: 'viewport', content: 'width=device-width, initial-scale=1'},
      {title: 'My Store'},
    ],
  }),
  // `preview`: whether this request is in preview mode. Reruns with every navigation and refresh,
  // so the bar goes when the bar's Exit turns preview off.
  loader: () => getPreview(),
  shellComponent: RootDocument,
  component: RootLayout,
})

function RootDocument({children}: {children: ReactNode}) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  )
}

function RootLayout() {
  const {preview} = Route.useLoaderData()
  const router = useRouter()
  const path = useLocation({select: (location) => location.pathname + location.searchStr})

  return (
    <>
      <Outlet />
      <VisualEditorHost
        enabled={preview}
        position="top"
        // Reruns the loaders (the bar's perspective and the hub's changes reach the page) in place.
        refresh={() => router.invalidate()}
        navigate={(href) => router.navigate({href})}
        path={path}
      />
    </>
  )
}
