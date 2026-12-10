import type {ReactNode} from 'react'
import {
  isRouteErrorResponse,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  useRouteLoaderData,
} from 'react-router'
import {VisualEditor} from 'sanity-plugin-visual-editor/react-router/client'

import {visualEditor} from '~/lib/visual-editor.server'

import type {Route} from './+types/root'

/** The README layout's `preview`: whether this request is in preview mode. */
export async function loader(args: Route.LoaderArgs) {
  return {preview: (await visualEditor.preview(args)).previewEnabled}
}

/** Whether the page is in preview: for `<VisualEditor>` and click-to-edit annotations. */
export function usePreview() {
  return useRouteLoaderData<typeof loader>('root')?.preview ?? false
}

export function Layout({children}: {children: ReactNode}) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        {/* In `Layout` rather than `App`, so the bar stays on error pages too. Loads the bar and
            follows the preview hub in preview only. */}
        <VisualEditor enabled={usePreview()} position="top" />
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  )
}

export default function App() {
  return <Outlet />
}

export function ErrorBoundary({error}: Route.ErrorBoundaryProps) {
  const status = isRouteErrorResponse(error) ? error.status : 500
  return <h1>{status === 404 ? 'Not found' : 'Something went wrong'}</h1>
}
