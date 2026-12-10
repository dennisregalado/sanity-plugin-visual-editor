import {defineConfig} from 'vitest/config'

export default defineConfig({
  // The Workers runtime module, for the Cloudflare preview hub tests.
  // `#visual-editor-bar` (package.json `imports`) points at `dist`; tests use the source, as tsconfig's
  // `paths` types it.
  resolve: {
    alias: {
      'cloudflare:workers': '/test/stubs/cloudflare-workers.ts',
      '#visual-editor-bar': '/src/bar/index.ts',
    },
  },
  test: {include: ['test/**/*.test.{ts,tsx}']},
})
