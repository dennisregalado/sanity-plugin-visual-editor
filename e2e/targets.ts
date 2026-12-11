/**
 * The example apps the suite runs against. Every scenario runs once per target, so adding an
 * example to the browser tests is one entry here (and one line in CI's `e2e` matrix).
 *
 * A target is the example's dev server, pointed at the local mock Sanity API, plus what differs
 * per framework: the route the Studio's preview URL opens, and the cookies that hold preview mode.
 * Everything a visitor sees and does must be the same on every target.
 */
import {DATASET, PROJECT_ID} from './fixtures/dataset.ts'

export const MOCK_SANITY_PORT = Number(process.env.MOCK_SANITY_PORT ?? 4310)
export const MOCK_SANITY_HOST = `http://127.0.0.1:${MOCK_SANITY_PORT}`

/** Placeholder secrets: they only have to match between the server and the tests. */
const SECRETS = {
  SANITY_API_READ_TOKEN: 'e2e-placeholder-token',
  VISUAL_EDITOR_SECRET: 'e2e-signing-secret-not-a-real-one',
}

/**
 * What the examples on the neutral handler (`createVisualEditorHandler`) read from their Worker
 * env, through the Cloudflare Vite plugin like SvelteKit's.
 */
const WORKERS_ENV = {
  ...SECRETS,
  SANITY_PROJECT_ID: PROJECT_ID,
  SANITY_DATASET: DATASET,
  SANITY_API_HOST: MOCK_SANITY_HOST,
  CLOUDFLARE_INCLUDE_PROCESS_ENV: 'true',
}

export type Target = {
  /** Playwright project name, and the `E2E_TARGETS` / CI matrix key. */
  name: string
  /** The example's directory under `examples/`. */
  dir: string
  port: number
  /** Starts the example's dev server on `port`, run in its directory. */
  command: string
  env: Record<string, string>
  /** The route the Studio's preview URL opens to turn preview on (`previewMode.enable`). */
  enablePath: string
  /** Cookies that hold an editor's preview session once `enablePath` has run. */
  editorCookies: string[]
  /** Cookies that hold a session opened from a short link. */
  linkCookies: string[]
  /**
   * Where the example puts the bar (checked by the screenshot tests). Targets with the same
   * placement share the whole-strip and open-menu baselines, so they must also configure the bar
   * alike (search on or off).
   */
  barPosition: 'top' | 'bottom'
  /**
   * Spec files only some adapters take part in, because the feature is theirs alone. Listed so
   * the difference is explicit; every other spec runs on every target.
   */
  extraSpecs?: string[]
}

export const targets: Target[] = [
  {
    name: 'sveltekit',
    dir: 'sveltekit',
    port: 4311,
    // `svelte-kit sync` first: on a fresh checkout Vite's dependency scan can otherwise run before
    // `.svelte-kit/` exists, skip pre-bundling, and reload the page mid-test when the browser
    // asks for a dependency it hasn't bundled yet.
    command: 'npx svelte-kit sync && npx vite dev --port 4311 --strictPort',
    env: {
      ...SECRETS,
      SANITY_PROJECT_ID: PROJECT_ID,
      SANITY_DATASET: DATASET,
      SANITY_PREVIEW_SECRET: 'e2e-preview-cookie-secret',
      SANITY_API_HOST: MOCK_SANITY_HOST,
      // The Cloudflare Vite plugin reads the Worker's secrets from `.dev.vars`, else from here.
      CLOUDFLARE_INCLUDE_PROCESS_ENV: 'true',
    },
    enablePath: '/preview/enable',
    editorCookies: ['__sanity_preview'],
    linkCookies: ['__sanity_preview_link'],
    barPosition: 'top', // `connectVisualEditor({position: 'top'})`, as the README shows
    // `?studio-preview`: published content, no bar, for Studio thumbnails. The Next.js adapter
    // has no equivalent.
    extraSpecs: ['studio-preview.spec.ts'],
  },
  {
    name: 'next',
    dir: 'next',
    port: 4312,
    command: 'npx next dev --port 4312',
    env: {
      ...SECRETS,
      NEXT_PUBLIC_SANITY_PROJECT_ID: PROJECT_ID,
      NEXT_PUBLIC_SANITY_DATASET: DATASET,
      SANITY_API_HOST: MOCK_SANITY_HOST,
      NEXT_TELEMETRY_DISABLED: '1',
    },
    enablePath: '/api/draft-mode/enable',
    editorCookies: ['__prerender_bypass', '__sanity_preview_editor'],
    linkCookies: ['__prerender_bypass', '__sanity_preview_link'],
    // `<PreviewBarHost />` has no placement option yet, so the bar is at the bottom.
    barPosition: 'bottom',
  },
  {
    name: 'react-router',
    dir: 'react-router',
    port: 4313,
    command: 'npx react-router dev --port 4313 --strictPort',
    env: {...WORKERS_ENV},
    enablePath: '/api/preview-mode/enable',
    editorCookies: ['__sanity_preview_editor'],
    linkCookies: ['__sanity_preview_link'],
    barPosition: 'top', // `<VisualEditor position="top" />`
    extraSpecs: ['studio-preview.spec.ts'],
  },
  {
    name: 'tanstack-start',
    dir: 'tanstack-start',
    port: 4314,
    command: 'npx vite dev --port 4314 --strictPort',
    env: {...WORKERS_ENV},
    enablePath: '/api/preview-mode/enable',
    editorCookies: ['__sanity_preview_editor'],
    linkCookies: ['__sanity_preview_link'],
    barPosition: 'top', // `<VisualEditorHost position="top" />`
    extraSpecs: ['studio-preview.spec.ts'],
  },
]

/** Every cookie any target uses for preview, plus the perspective cookie they share. */
export const PREVIEW_COOKIES = [
  ...new Set([
    ...targets.flatMap((target) => [...target.editorCookies, ...target.linkCookies]),
    'sanity-preview-perspective',
  ]),
]

/** `E2E_TARGETS=next,sveltekit` runs a subset; unset runs them all. */
export function selectedTargets() {
  const names = process.env.E2E_TARGETS?.split(',').map((name) => name.trim())
  if (!names?.length) return targets
  const unknown = names.filter((name) => !targets.some((target) => target.name === name))
  if (unknown.length) throw new Error(`Unknown E2E_TARGETS: ${unknown.join(', ')}`)
  return targets.filter((target) => names.includes(target.name))
}
