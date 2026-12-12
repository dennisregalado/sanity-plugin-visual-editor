/**
 * First-edit benchmark: how long an unsaved Studio edit takes to show on the preview page.
 *
 * Scenarios, each a burst of `--keys` keystrokes `--interval` ms apart, started `--think` ms after
 * the page is ready:
 *
 * - `cold`: the hub has just started (no instance in memory, as after an eviction or a deploy;
 *   from its save, or from nothing with `--persist off`) and the editor opens the page;
 * - `evicted`: the hub instance went away and came back while the page stayed open (the tab
 *   reconnects and reloads its data);
 * - `idle`: the hub is warm, but the Studio's edit socket has closed (the hub closes it after
 *   15–20 min), so the first keystroke goes as a POST while it reopens;
 * - `warm`: everything running and verified;
 * - `again`: a second burst a few seconds after the previous scenario's, with whatever state that
 *   left (after `cold`: does the hub recover by itself?);
 * - `typing`: sustained typing on a warm hub: `--typing-keys` keystrokes `--typing-interval` ms
 *   apart (default 20 at 100 ms). Reports how long the page takes to settle after the last
 *   keystroke (its text shown, and every refresh request finished) and how many refresh requests
 *   the tab issued, and how many ran at once.
 *
 * `idle` and `warm` start from a restarted hub whose queries have been verified, so no scenario
 * depends on what an earlier one left, except `again`.
 *
 * The first keystroke is broken into stages: Studio queue → sent (socket or POST) → hub publish
 * (the event's `at`) → tab receives the event → the page's refresh request starts → the new text
 * is in the DOM.
 *
 * What runs: the mock Sanity API with Sanity's timings (`/listen` ~50 ms, the Live Content API
 * ~1 s after a save, `--latency` ms per query, `--docs` filler documents for the mirror to load),
 * the preview hub from this checkout under `wrangler dev` (`bench/hub/`), the example app (`--mode
 * prod`: its production build under `wrangler dev`, with real WebSockets; `--mode dev`: its dev
 * server, where tabs long-poll and edits are POSTs), and Chromium. The Studio is the library's own
 * live-edit transport (`src/studio/live-edit-transport.ts`) in a second tab: it opens its socket
 * when the document opens, and the benchmark autosaves as the Studio does (a second after the
 * first keystroke, every second while typing, and once after the last).
 *
 *   node bench/first-edit.ts --target next [--mode prod] [--runs 5] [--think 500] [--assert]
 *   node bench/first-edit.ts --target tanstack-start --scenarios typing --runs 5
 *
 * `--rtt` adds that many ms of round trip to the preview page's HTTP requests (Chromium's network
 * emulation; WebSocket frames are not delayed), and `--hub-rtt` to every read the storefront makes
 * from the hub (`bench/hub/`): a deployed storefront is tens of ms from the browser, and its
 * Worker is often in another location than the hub's Durable Object.
 *
 * `--assert` fails the run when a first keystroke after a hub start is much slower than a warm
 * one: its median above three times the warm median plus {@link ASSERT_SLACK_MS}.
 *
 * Needs the root `npm ci` (esbuild), the example's `npm ci`, and `e2e`'s. Prints a table and
 * writes the raw numbers to `bench/results/<target>-<mode>.json`.
 */
import {spawn, type ChildProcess} from 'node:child_process'
import {mkdirSync, rmSync, writeFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'

import {chromium, type Page} from '@playwright/test'

import {HEADINGS, STUDIO_PREVIEW_URL_SECRET} from '../fixtures/dataset.ts'
import {isolateContext} from '../support/browser.ts'
import {previewUrl} from '../support/test.ts'
import {MOCK_SANITY_HOST, MOCK_SANITY_PORT, targets} from '../targets.ts'

const {values: args} = parseArgs({
  options: {
    target: {type: 'string', default: 'sveltekit'},
    mode: {type: 'string', default: 'prod'},
    runs: {type: 'string', default: '5'},
    scenarios: {type: 'string', default: 'cold,again,evicted,idle,warm'},
    think: {type: 'string', default: '500'},
    keys: {type: 'string', default: '10'},
    interval: {type: 'string', default: '150'},
    'typing-keys': {type: 'string', default: '20'},
    'typing-interval': {type: 'string', default: '100'},
    latency: {type: 'string', default: '80'},
    docs: {type: 'string', default: '3000'},
    persist: {type: 'string', default: 'on'},
    rtt: {type: 'string', default: '0'},
    'hub-rtt': {type: 'string', default: '0'},
    'skip-build': {type: 'boolean', default: false},
    assert: {type: 'boolean', default: false},
  },
})

const root = fileURLToPath(new URL('../../', import.meta.url))
const e2e = `${root}e2e/`
const here = `${e2e}bench/`
const HUB_PORT = 8799
const HUB = `http://localhost:${HUB_PORT}`
const RUNS = Number(args.runs)
const THINK_MS = Number(args.think)
const KEYS = Number(args.keys)
const INTERVAL_MS = Number(args.interval)
const TYPING = {keys: Number(args['typing-keys']), interval: Number(args['typing-interval'])}
/** The Studio saves at most once a second while an editor types. */
const AUTOSAVE_MS = 1_000
const TIMEOUT_MS = 20_000
/** `--assert`: allowed on top of three times the warm median (a load, a verification). */
const ASSERT_SLACK_MS = 500

const target = targets.find((t) => t.name === args.target)
if (!target) throw new Error(`Unknown target ${args.target}`)
const dir = `${root}examples/${target.dir}`
const origin = `http://localhost:${target.port}`
const hubState = `${here}.state`
const wrangler = `${dir}/node_modules/.bin/wrangler`

/** What the examples on the neutral handler read from their Worker env. */
const WORKERS_VARS = [
  'SANITY_API_READ_TOKEN',
  'VISUAL_EDITOR_SECRET',
  'SANITY_PROJECT_ID',
  'SANITY_DATASET',
  'SANITY_API_HOST',
]

/** Production builds: how to build each example and serve it under `wrangler dev`. */
const PROD: Record<string, {build: string; vars: string[]}> = {
  sveltekit: {
    build: 'npx vite build',
    vars: [
      'SANITY_API_READ_TOKEN',
      'VISUAL_EDITOR_SECRET',
      'SANITY_PROJECT_ID',
      'SANITY_DATASET',
      'SANITY_PREVIEW_SECRET',
      'SANITY_API_HOST',
    ],
  },
  next: {
    build: 'npx opennextjs-cloudflare build',
    vars: ['SANITY_API_READ_TOKEN', 'VISUAL_EDITOR_SECRET', 'SANITY_API_HOST'],
  },
  // The Cloudflare Vite plugin writes the built Worker's config, and `wrangler dev` follows it.
  'tanstack-start': {build: 'npx vite build', vars: WORKERS_VARS},
  'react-router': {build: 'npx react-router build', vars: WORKERS_VARS},
}

const children: ChildProcess[] = []
let stopping = false

function start(command: string, cwd: string, env: Record<string, string>, name: string) {
  const child = spawn(command, {cwd, env: {...process.env, ...env}, shell: true, detached: true})
  const lines: string[] = []
  const keep = (chunk: Buffer) => {
    lines.push(chunk.toString())
    if (lines.length > 200) lines.shift()
  }
  child.stdout?.on('data', keep)
  child.stderr?.on('data', keep)
  child.on('exit', (code) => {
    if (code && !stopping) console.error(`[${name}] exited ${code}\n${lines.join('').slice(-3000)}`)
  })
  children.push(child)
  return child
}

function stop(child: ChildProcess) {
  try {
    process.kill(-child.pid!, 'SIGTERM')
  } catch {
    // Gone already.
  }
}

function run(command: string, cwd: string, env: Record<string, string>) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, {cwd, env: {...process.env, ...env}, shell: true})
    let output = ''
    child.stdout.on('data', (chunk) => (output += chunk))
    child.stderr.on('data', (chunk) => (output += chunk))
    child.on('exit', (code) =>
      code ? reject(new Error(`${command} exited ${code}\n${output.slice(-3000)}`)) : resolve(),
    )
  })
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function until(check: () => Promise<boolean>, timeout = 120_000, label = 'condition') {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await check().catch(() => false)) return
    await sleep(50)
  }
  throw new Error(`timed out waiting for ${label}`)
}

let hub: ChildProcess | null = null

/** (Re)start the hub Worker: a new instance, from its save unless `fresh`. */
async function startHub({fresh}: {fresh: boolean}) {
  if (hub) {
    stop(hub)
    await until(
      () =>
        fetch(`${HUB}/stats`).then(
          () => false,
          () => true,
        ),
      20_000,
      'hub stop',
    )
  }
  if (fresh) rmSync(hubState, {recursive: true, force: true})
  hub = start(
    `${wrangler} dev -c bench/hub/wrangler.jsonc --port ${HUB_PORT} --persist-to ${hubState}` +
      ` --var MOCK_SANITY_HOST:${MOCK_SANITY_HOST}` +
      ` --var HUB_RTT_MS:${args['hub-rtt']}` +
      (args.persist === 'off' ? ' --var PREVIEW_HUB_PERSIST:off' : ''),
    e2e,
    {WRANGLER_SEND_METRICS: 'false'},
    'hub',
  )
  await until(async () => (await fetch(`${HUB}/stats`)).ok, 60_000, 'hub start')
}

/** The drafts hub's `/stats` (the instance the storefront's `hubFor('drafts')` reaches). */
async function stats(): Promise<any> {
  return (await fetch(`${HUB}/stats`, {headers: {'x-preview-perspective': 'drafts'}})).json()
}

async function mock(path: string, body: unknown) {
  await fetch(`${MOCK_SANITY_HOST}${path}`, {method: 'POST', body: JSON.stringify(body)})
}

/** The Studio's live-edit transport, built for the browser. */
async function transportBundle(): Promise<string> {
  // The root's esbuild (the e2e package does not depend on it).
  const require = createRequire(`${root}package.json`)
  const {build} = require('esbuild') as {
    build(options: Record<string, unknown>): Promise<{outputFiles: {text: string}[]}>
  }
  const output = await build({
    entryPoints: [`${root}src/studio/live-edit-transport.ts`],
    bundle: true,
    format: 'iife',
    globalName: 'LiveEditTransport',
    // Init scripts run in a function scope: make the global explicit.
    footer: {js: 'window.LiveEditTransport = LiveEditTransport'},
    platform: 'browser',
    write: false,
    logLevel: 'silent',
  })
  return output.outputFiles[0].text
}

/**
 * In every page: when preview events arrive, when refresh requests start, when the heading
 * changes, and when the Studio sends an edit.
 */
function instrument() {
  type Mark = {kind: string; at: number; detail?: unknown}
  const marks: Mark[] = []
  ;(window as unknown as {__bench: Mark[]}).__bench = marks
  let requests = 0
  const isEvents = (url: string) => /\/api\/preview\/(events|socket)/.test(url)
  const isEdit = (url: string) => /\/api\/preview\/live-edit(\/socket)?(\?|$)/.test(url)
  const received = (data: {events?: unknown[]; reset?: boolean; cursor?: string}, at: number) => {
    if (data.events?.length || data.reset) marks.push({kind: 'event', at, detail: data})
    else marks.push({kind: 'cursor', at, detail: data.cursor})
  }
  const NativeSocket = window.WebSocket
  window.WebSocket = class extends NativeSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols)
      const href = String(url)
      if (isEvents(href)) {
        this.addEventListener('message', (event) => {
          if (typeof event.data !== 'string' || event.data === 'pong') return
          received(JSON.parse(event.data), Date.now())
        })
      }
      if (isEdit(href)) {
        const send = this.send.bind(this)
        this.send = (data) => {
          if (data !== 'ping') marks.push({kind: 'sent', at: Date.now(), detail: 'socket'})
          send(data)
        }
      }
    }
  } as typeof WebSocket
  const nativeFetch = window.fetch
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    if (isEdit(url)) {
      marks.push({kind: 'sent', at: Date.now(), detail: 'post'})
      const response = await nativeFetch(input, init)
      marks.push({kind: 'accepted', at: Date.now(), detail: response.status})
      return response
    }
    if (!isEvents(url)) {
      const headers = new Headers(input instanceof Request ? input.headers : init?.headers)
      // SvelteKit `__data.json`, Next.js RSC, React Router `.data`, TanStack Start server functions.
      const isRefresh =
        /__data\.json|_rsc=|\.data(\?|$)|\/_serverFn\//.test(url) || headers.has('rsc')
      if (!isRefresh) return nativeFetch(input, init)
      const id = ++requests
      marks.push({kind: 'refresh', at: Date.now(), detail: {id, url}})
      const end = (outcome: string) =>
        marks.push({kind: 'refresh-end', at: Date.now(), detail: {id, outcome}})
      try {
        const response = await nativeFetch(input, init)
        response
          .clone()
          .arrayBuffer()
          .then(
            () => end('done'),
            () => end('aborted'),
          )
        return response
      } catch (error) {
        end('aborted')
        throw error
      }
    }
    const response = await nativeFetch(input, init)
    const at = Date.now()
    response
      .clone()
      .json()
      .then((data) => received(data, at))
      .catch(() => {})
    return response
  }
  new MutationObserver(() => {
    const text = document.querySelector('main h1')?.textContent ?? ''
    const last = marks.findLast((mark) => mark.kind === 'text')
    if (last?.detail !== text) marks.push({kind: 'text', at: Date.now(), detail: text})
  }).observe(document, {subtree: true, childList: true, characterData: true})
}

type Mark = {kind: string; at: number; detail?: any}
const marks = (page: Page) => page.evaluate(() => (window as any).__bench as Mark[])

/** Open the page and wait until it follows the hub (its first events message). */
async function open(page: Page) {
  await page.goto('/')
  await page.locator('main h1').waitFor()
  await until(
    async () => (await marks(page)).some((m) => m.kind === 'cursor' || m.kind === 'event'),
    30_000,
    'subscribe',
  )
}

/** The Studio tab: a fresh live-edit transport; `open` opens its socket, as opening a document does. */
async function studioTransport(studio: Page, {open}: {open: boolean}) {
  await studio.evaluate((open) => {
    const w = window as any
    w.__transport = w.LiveEditTransport.createLiveEditTransport(
      '/api/preview/live-edit',
      '/studio',
      'bench',
    )
    if (open) void w.__transport.editSocket(null, 'bench')
  }, open)
}

let burstCount = 0

/** The draft as the form holds it after keystroke `k` of burst `b`. */
function draft(b: number, k: number) {
  return {
    _id: 'drafts.homepage',
    _type: 'homepage',
    heading: `${HEADINGS.drafts} ${b}.${k}`,
    sections: [{_key: 'intro', _type: 'section', title: 'Free shipping on every order'}],
  }
}

type Sample = {
  scenario: string
  /** First keystroke: queued → its text (or a later one's) on the page. */
  first: number
  /** Every keystroke of the burst: the median and the slowest. */
  median: number
  slowest: number
  /** First keystroke's stages. */
  studio: number | null
  hub: number | null
  tab: number | null
  refresh: number | null
  dom: number | null
  via: string
  source: string | null
  /** Last keystroke → its text on the page. */
  settle: number
  /** Last keystroke → every refresh request the burst started has finished. */
  idle: number | null
  /** Refresh requests the tab started from the first keystroke until it was idle. */
  refreshes: number
  /** Most refresh requests in flight at once. */
  concurrent: number
  /** Refresh requests that were aborted (the browser stopped waiting; the server may not have). */
  aborted: number
}

/**
 * An editor types `keys` keystrokes `interval` ms apart in the Studio tab; the Studio autosaves a
 * second after the first, every second while typing goes on, and once after the last. Returns how
 * long each keystroke took to show (its text, or a later keystroke's), and what the page's refresh
 * requests did meanwhile.
 */
async function burst(
  studio: Page,
  page: Page,
  scenario: string,
  {keys, interval}: {keys: number; interval: number} = {keys: KEYS, interval: INTERVAL_MS},
): Promise<Sample> {
  const b = ++burstCount
  const from = (await marks(page)).length
  const studioFrom = (await marks(studio)).length
  const queued: number[] = []
  let latest = draft(b, 0)
  const save = () => void mock('/__e2e/mutate', {document: latest})
  const saver = setInterval(save, AUTOSAVE_MS)
  for (let k = 1; k <= keys; k++) {
    latest = draft(b, k)
    const at = await studio.evaluate((doc) => {
      const at = Date.now()
      ;(window as any).__transport.queue(doc, null, 'bench')
      return at
    }, latest)
    queued.push(at)
    await sleep(Math.max(0, at + interval - Date.now()))
  }
  clearInterval(saver)
  setTimeout(save, AUTOSAVE_MS)
  const last = draft(b, keys).heading
  try {
    await page.locator('main h1', {hasText: last}).waitFor({timeout: TIMEOUT_MS})
  } catch (error) {
    console.error(JSON.stringify((await marks(page)).slice(from)).slice(0, 4000))
    console.error(JSON.stringify(await stats()))
    throw error
  }
  // Every refresh request the burst started has answered (or was given up).
  const outstanding = (list: Mark[]) => {
    const ended = new Set(list.filter((m) => m.kind === 'refresh-end').map((m) => m.detail.id))
    return list.filter((m) => m.kind === 'refresh' && !ended.has(m.detail.id)).length
  }
  await until(
    async () => outstanding((await marks(page)).slice(from)) === 0,
    TIMEOUT_MS,
    'refreshes to finish',
  ).catch(() => console.warn('refresh requests still running'))
  const all = (await marks(page)).slice(from)
  const studioMarks = (await marks(studio)).slice(studioFrom)
  const shownAt = (k: number) =>
    all.find((mark) => {
      if (mark.kind !== 'text') return false
      const match = new RegExp(`${b}\\.(\\d+)$`).exec(String(mark.detail))
      return match !== null && Number(match[1]) >= k
    })!.at
  const latencies = queued.map((at, i) => shownAt(i + 1) - at)
  const first = queued[0]
  const shown = shownAt(1)
  const sent = studioMarks.find((mark) => mark.kind === 'sent' && mark.at >= first)
  const event = all.find(
    (mark) => mark.kind === 'event' && mark.at >= first && mark.at <= shown && !mark.detail.reset,
  )
  const published = event?.detail.events.at(-1)
  const refresh = all.find((mark) => mark.kind === 'refresh' && event && mark.at >= event.at)
  const sorted = [...latencies].sort((x, y) => x - y)
  // Refresh requests from the first keystroke on, and how many overlapped.
  const started = all.filter((m) => m.kind === 'refresh' && m.at >= first)
  const ids = new Set(started.map((m) => m.detail.id))
  const ends = all.filter((m) => m.kind === 'refresh-end' && ids.has(m.detail.id))
  let open = 0
  let concurrent = 0
  for (const mark of all) {
    if (mark.kind === 'refresh' && ids.has(mark.detail.id))
      concurrent = Math.max(concurrent, ++open)
    else if (mark.kind === 'refresh-end' && ids.has(mark.detail.id)) open--
  }
  const lastKey = queued.at(-1)!
  return {
    scenario,
    first: latencies[0],
    median: sorted[Math.floor(sorted.length / 2)],
    slowest: sorted.at(-1)!,
    studio: sent ? sent.at - first : null,
    hub: published && sent ? published.at - sent.at : null,
    tab: event && published ? event.at - published.at : null,
    refresh: refresh && event ? refresh.at - event.at : null,
    dom: event ? shown - (refresh?.at ?? event.at) : null,
    via: sent?.detail ?? 'none',
    source: published?.source ?? null,
    settle: shownAt(keys) - lastKey,
    idle: ends.length ? Math.max(...ends.map((m) => m.at)) - lastKey : null,
    refreshes: started.length,
    concurrent,
    aborted: ends.filter((m) => m.detail.outcome === 'aborted').length,
  }
}

/** Every query the page read is trusted for local evaluation. */
async function waitWarm() {
  await until(
    async () => {
      const s = await stats()
      return s.entries > 0 && s.local.unknown === 0 && s.local.off === 0
    },
    30_000,
    'warm hub',
  ).catch(async () => console.warn('hub not fully trusted:', JSON.stringify((await stats()).local)))
}

async function main() {
  mkdirSync(`${here}results`, {recursive: true})
  start(
    'node mock-sanity/server.ts',
    e2e,
    {
      MOCK_SANITY_PORT: String(MOCK_SANITY_PORT),
      MOCK_SANITY_LATENCY_MS: args.latency!,
      MOCK_SANITY_SYNC_TAGS: '1',
      MOCK_SANITY_EXTRA_DOCS: args.docs!,
    },
    'mock',
  )
  await until(async () => (await fetch(`${MOCK_SANITY_HOST}/__e2e/health`)).ok, 30_000, 'mock')
  await startHub({fresh: true})
  if (args.mode === 'prod') {
    const prod = PROD[target!.name]
    if (!prod) throw new Error(`No production run for ${target!.name}`)
    // The build reads the env vars it validates; `CLOUDFLARE_INCLUDE_PROCESS_ENV` would copy the
    // whole environment into the build's `.dev.vars`.
    const {CLOUDFLARE_INCLUDE_PROCESS_ENV: _, ...env} = target!.env
    if (!args['skip-build']) await run(prod.build, dir, env)
    const vars = prod.vars.map((name) => `--var ${name}:${target!.env[name]}`).join(' ')
    start(`${wrangler} dev --port ${target!.port} ${vars}`, dir, {}, target!.name)
  } else {
    start(target!.command, dir, target!.env, target!.name)
  }
  await until(async () => (await fetch(`${origin}/`)).status < 500, 180_000, 'site')

  const browser = await chromium.launch()
  const context = await browser.newContext({baseURL: origin})
  await isolateContext(context)
  await context.addInitScript(instrument)
  await context.addInitScript({content: await transportBundle()})
  const page = await context.newPage()
  if (Number(args.rtt)) {
    const cdp = await context.newCDPSession(page)
    await cdp.send('Network.enable')
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: Number(args.rtt),
      downloadThroughput: -1,
      uploadThroughput: -1,
    })
  }
  // Enter preview, and settle the server (first compiles, dependency optimisation).
  await page.goto(previewUrl(target!, '/'))
  await page.waitForURL(`${origin}/`)
  for (let i = 0; i < 3; i++) await open(page)
  // The Studio: same origin, with a live-edit session.
  const studio = await context.newPage()
  await studio.goto('/pages/about')
  const session = await studio.evaluate(
    async (secret) =>
      (
        await fetch(
          `/api/preview/live-edit/session?sanity-preview-secret=${encodeURIComponent(secret)}`,
          {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'},
        )
      ).status,
    STUDIO_PREVIEW_URL_SECRET,
  )
  if (session !== 204) throw new Error(`live-edit session answered ${session}`)
  await studioTransport(studio, {open: true})
  // One burst to settle the edit and refresh paths (compiles, first module loads).
  await burst(studio, page, 'setup')
  await sleep(3_000)

  const samples: Sample[] = []
  const scenarios = args.scenarios!.split(',')
  for (let i = 0; i < RUNS; i++) {
    for (const scenario of scenarios) {
      if (scenario === 'cold') {
        await startHub({fresh: args.persist === 'off'})
        // The Visual Editor opens the document (its edit socket) and the page together.
        await studioTransport(studio, {open: true})
        await open(page)
      } else if (scenario === 'evicted') {
        await open(page)
        await sleep(1_000)
        const before = (await marks(page)).length
        await startHub({fresh: args.persist === 'off'})
        // The tab reconnects (a reset), refreshes, and reads through the new instance.
        await until(
          async () => {
            const after = (await marks(page)).slice(before)
            const reset = after.find((m) => m.kind === 'event' && m.detail.reset)
            // By time: a polled reset is recorded once its body is read, after the refresh starts.
            return !!reset && after.some((m) => m.kind === 'refresh' && m.at >= reset.at - 50)
          },
          // A socket the old instance never closed is found dead by its next ping (≤ 30 s).
          60_000,
          'tab reload',
        ).catch(async (error) => {
          console.error(JSON.stringify((await marks(page)).slice(before)).slice(0, 3000))
          throw error
        })
        await until(async () => (await stats()).entries > 0, 30_000, 'reads through the hub')
      } else if (scenario === 'again') {
        // Straight after the previous scenario's burst: whatever state it left.
      } else if (scenario === 'idle') {
        await startHub({fresh: false})
        await open(page)
        await waitWarm()
        // The hub closed the Studio's edit socket a while ago; it reopens on the next edit.
        await studioTransport(studio, {open: false})
        await sleep(1_000)
      } else {
        await startHub({fresh: false})
        await studioTransport(studio, {open: true})
        await open(page)
        await waitWarm()
        await sleep(1_000)
      }
      await sleep(THINK_MS)
      const sample = await burst(
        studio,
        page,
        scenario,
        scenario === 'typing' ? TYPING : {keys: KEYS, interval: INTERVAL_MS},
      )
      samples.push(sample)
      console.log(JSON.stringify(sample))
      // Let the autosaves and their Live events pass.
      await sleep(AUTOSAVE_MS + 3_000)
    }
  }

  const median = (values: (number | null)[]) => {
    const sorted = values.filter((v): v is number => typeof v === 'number').sort((a, b) => a - b)
    return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null
  }
  const summary = scenarios.map((scenario) => {
    const rows = samples.filter((s) => s.scenario === scenario)
    return {
      scenario,
      runs: rows.length,
      first: median(rows.map((r) => r.first)),
      firstMax: Math.max(...rows.map((r) => r.first)),
      burstMedian: median(rows.map((r) => r.median)),
      burstSlowest: median(rows.map((r) => r.slowest)),
      studio: median(rows.map((r) => r.studio)),
      hub: median(rows.map((r) => r.hub)),
      tab: median(rows.map((r) => r.tab)),
      refresh: median(rows.map((r) => r.refresh)),
      dom: median(rows.map((r) => r.dom)),
      settle: median(rows.map((r) => r.settle)),
      idle: median(rows.map((r) => r.idle)),
      refreshes: median(rows.map((r) => r.refreshes)),
      concurrent: median(rows.map((r) => r.concurrent)),
      aborted: median(rows.map((r) => r.aborted)),
      source: [...new Set(rows.map((r) => r.source))].join(','),
    }
  })
  console.table(summary)
  console.log(`rtt ${args.rtt} ms, hub-rtt ${args['hub-rtt']} ms`)
  writeFileSync(
    `${here}results/${target!.name}-${args.mode}.json`,
    JSON.stringify({target: target!.name, args, summary, samples}, null, 2),
  )
  await browser.close()

  if (args.assert) {
    const warm = summary.find((row) => row.scenario === 'warm')?.first
    if (warm == null) throw new Error('--assert needs the warm scenario')
    const budget = warm * 3 + ASSERT_SLACK_MS
    const slow = summary.filter((row) => row.first !== null && row.first > budget)
    if (slow.length) {
      throw new Error(
        `first edit over budget (${budget} ms): ${slow.map((r) => `${r.scenario} ${r.first} ms`).join(', ')}`,
      )
    }
    console.log(`every scenario's first edit within ${budget} ms`)
  }
}

main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(() => {
    stopping = true
    for (const child of children) stop(child)
    setTimeout(() => process.exit(), 1_000)
  })
