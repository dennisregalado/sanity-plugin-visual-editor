import {fileURLToPath} from 'node:url'

import {defineConfig, devices} from '@playwright/test'

import {MOCK_SANITY_HOST, MOCK_SANITY_PORT, selectedTargets, targets} from './targets.ts'

const CI = Boolean(process.env.CI)
const examples = fileURLToPath(new URL('../examples/', import.meta.url))
const selected = selectedTargets()
const extraSpecs = targets.flatMap((target) => target.extraSpecs ?? [])

export default defineConfig({
  testDir: './tests',
  // One baseline per screenshot, shared by every target: the bar must look the same on each.
  snapshotPathTemplate: '{testDir}/__screenshots__/{arg}{ext}',
  globalSetup: './support/warm-up.ts',
  // Dev servers compile on demand; one worker per run keeps them from thrashing on CI runners.
  workers: CI ? 1 : 2,
  forbidOnly: CI,
  // A retry is reported as flaky, never as a pass; a real regression fails both attempts.
  retries: CI ? 1 : 0,
  timeout: 60_000,
  expect: {
    timeout: 15_000,
    toHaveScreenshot: {animations: 'disabled', caret: 'hide', scale: 'css'},
  },
  reporter: CI
    ? [['list'], ['html', {open: 'never', outputFolder: 'playwright-report'}]]
    : [['list']],
  use: {
    ...devices['Desktop Chrome'],
    viewport: {width: 1280, height: 720},
    deviceScaleFactor: 1,
    locale: 'en-US',
    timezoneId: 'UTC',
    colorScheme: 'light',
    reducedMotion: 'reduce',
    trace: 'off',
    screenshot: 'only-on-failure',
  },
  projects: selected.map((target) => ({
    name: target.name,
    testIgnore: extraSpecs.filter((spec) => !target.extraSpecs?.includes(spec)),
    use: {target, baseURL: `http://localhost:${target.port}`},
  })),
  webServer: [
    {
      command: 'node mock-sanity/server.ts',
      url: `${MOCK_SANITY_HOST}/__e2e/health`,
      env: {MOCK_SANITY_PORT: String(MOCK_SANITY_PORT)},
      reuseExistingServer: false,
      stdout: 'pipe',
    },
    ...selected.map((target) => ({
      command: target.command,
      cwd: `${examples}${target.dir}`,
      url: `http://localhost:${target.port}/`,
      // Config lookups (browserslist, through React Router's Babel transform) stop at the example,
      // as in a standalone app, instead of reaching this repository's own `package.json`.
      env: {...target.env, BROWSERSLIST_ROOT_PATH: `${examples}${target.dir}`},
      // Never a server started by hand: it could be talking to a real Sanity project.
      reuseExistingServer: false,
      timeout: 180_000,
    })),
  ],
})
