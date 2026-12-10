/**
 * Global setup: brings each example's dev server to a steady state before any test runs. On a
 * first run Vite discovers and pre-bundles dependencies (then reloads), and Next compiles each
 * route on its first request; tests that met either would time out or see a reload mid-step.
 * Visiting every route once, in a real browser, settles both.
 */
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'

import {chromium, type FullConfig} from '@playwright/test'

import {selectedTargets, type Target} from '../targets.ts'
import {isolateContext} from './browser.ts'
import {previewUrl} from './test.ts'

const examples = fileURLToPath(new URL('../../examples/', import.meta.url))

/** Requests `url` until it answers below 500 `times` times in a row. */
async function settle(url: string, init: RequestInit = {}, times = 3) {
  const deadline = Date.now() + 120_000
  let streak = 0
  while (streak < times) {
    if (Date.now() > deadline) throw new Error(`warm-up: ${url} never settled`)
    const response = await fetch(url, {...init, redirect: 'manual'}).catch(() => null)
    streak = response && response.status < 500 ? streak + 1 : 0
    await new Promise((resolve) => setTimeout(resolve, streak ? 200 : 1000))
  }
}

async function warm(target: Target) {
  // Wrangler prefers an example's `.dev.vars` over the suite's environment, which would point
  // the server at a real project instead of the mock.
  if (existsSync(`${examples}${target.dir}/.dev.vars`)) {
    throw new Error(
      `examples/${target.dir}/.dev.vars would override the suite's settings; move it aside to run the browser tests`,
    )
  }
  const origin = `http://localhost:${target.port}`
  const post = {method: 'POST', headers: {origin, 'content-type': 'application/json'}, body: '{}'}
  for (const path of ['/', '/pages/about', '/p/warm-up-unknown-code', previewUrl(target)]) {
    await settle(origin + path)
  }
  for (const action of ['perspective', 'share', 'exit']) {
    await settle(`${origin}/__visual-editor/${action}`, post)
  }

  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({baseURL: origin})
    await isolateContext(context)
    const page = await context.newPage()
    // Twice: the first pass may end in the dependency optimizer's reload. Each pass takes the
    // paths the tests do (a perspective switch, every menu) so whatever they load is bundled.
    const bar = page.frameLocator('iframe[title="Sanity preview bar"]')
    const nav = bar.getByRole('navigation', {name: 'Sanity preview'})
    for (let pass = 0; pass < 2; pass++) {
      await page.goto(previewUrl(target))
      await nav.waitFor({timeout: 90_000})
      await nav.getByRole('button', {name: /^Perspective: /}).click()
      await bar.getByRole('menuitem', {name: /^Published\b/}).click()
      await nav.getByRole('button', {name: 'Perspective: Published'}).waitFor()
      for (const menu of ['Share preview', 'More preview options']) {
        await nav.getByRole('button', {name: menu}).click()
        await bar.getByRole('menuitem').first().waitFor()
        await page.keyboard.press('Escape')
      }
      // Not `networkidle`: preview pages keep a live-events request open.
      await page.goto('/pages/about')
      await page.locator('main h1').waitFor()
    }
  } finally {
    await browser.close()
  }
}

export default async function warmUp(_config: FullConfig) {
  for (const target of selectedTargets()) await warm(target)
}
