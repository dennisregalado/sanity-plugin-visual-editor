/**
 * What every browser context in the suite gets: no request leaves the machine. The examples'
 * servers talk to the mock Sanity API; the browser's own calls to Sanity (the bar's `/users/me`
 * session check, its Inter webfont) are answered here from fixed files.
 */
import {createRequire} from 'node:module'
import {readFileSync} from 'node:fs'

import type {BrowserContext, Route} from '@playwright/test'

import {PROJECT_ID, STUDIO_USER} from '../fixtures/dataset.ts'

const require = createRequire(import.meta.url)

/**
 * The bar declares Inter from Sanity's CDN (`src/bar/document-css.ts`). The suite serves the same
 * family from `@fontsource/inter`, pinned, so screenshots don't depend on the network or on the
 * fonts installed on the machine.
 */
const FONTS: Record<string, string> = {
  'Inter-Regular.woff2': '@fontsource/inter/files/inter-latin-400-normal.woff2',
  'Inter-Medium.woff2': '@fontsource/inter/files/inter-latin-500-normal.woff2',
  'Inter-SemiBold.woff2': '@fontsource/inter/files/inter-latin-600-normal.woff2',
}
const fontFiles = new Map(
  Object.entries(FONTS).map(([name, file]) => [name, readFileSync(require.resolve(file))]),
)

export type StudioSession = 'signed-in' | 'signed-out'

function isLocal(url: URL) {
  return url.hostname === 'localhost' || url.hostname === '127.0.0.1'
}

function corsHeaders(route: Route): Record<string, string> {
  const origin = route.request().headers()['origin']
  return origin
    ? {'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true'}
    : {}
}

/**
 * Answers the browser's requests to anything but localhost. Unknown hosts are aborted (and
 * recorded), so a new external call shows up in a test instead of reaching the internet.
 */
export async function isolateContext(
  context: BrowserContext,
  {session = 'signed-in'}: {session?: StudioSession} = {},
) {
  const unexpected: string[] = []
  await context.route(
    (url) => !isLocal(url),
    async (route) => {
      const url = new URL(route.request().url())
      if (url.hostname === 'studio-static.sanity.io') {
        const body = fontFiles.get(url.pathname.slice(1))
        if (body) {
          return route.fulfill({
            body,
            contentType: 'font/woff2',
            headers: {'access-control-allow-origin': '*'},
          })
        }
      }
      if (url.hostname === `${PROJECT_ID}.api.sanity.io` && url.pathname.endsWith('/users/me')) {
        if (route.request().method() === 'OPTIONS') {
          return route.fulfill({
            status: 204,
            headers: {
              ...corsHeaders(route),
              'access-control-allow-headers': 'authorization',
            },
          })
        }
        return session === 'signed-in'
          ? route.fulfill({json: STUDIO_USER, headers: corsHeaders(route)})
          : route.fulfill({status: 401, json: {}, headers: corsHeaders(route)})
      }
      unexpected.push(`${route.request().method()} ${url.href}`)
      return route.abort('blockedbyclient')
    },
  )
  return {unexpected}
}

/**
 * Pins the bar's live-updates transport to "nothing to follow" (the events route's `204`, as for
 * the Published perspective). The suite runs no preview hub, so otherwise the transport fails and
 * a "Live updates paused" toast appears at a time that depends on retries, which a screenshot
 * could catch or miss.
 */
export async function stubLiveTransport(context: BrowserContext) {
  await context.routeWebSocket(/\/api\/preview\/socket/, (socket) => socket.close())
  await context.route(/\/api\/preview\/events/, (route) => route.fulfill({status: 204}))
}
