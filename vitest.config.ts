import {defineConfig} from 'vitest/config'

export default defineConfig({
  // The Workers runtime module, for the Cloudflare preview hub tests.
  resolve: {alias: {'cloudflare:workers': '/test/stubs/cloudflare-workers.ts'}},
  test: {include: ['test/**/*.test.{ts,tsx}']},
})
