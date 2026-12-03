import {svelte} from '@sveltejs/vite-plugin-svelte'
import {defineConfig} from 'vitest/config'

export default defineConfig({
  // The SvelteKit components (`src/svelte`) compile for the browser, as in a site's client build.
  plugins: [svelte({compilerOptions: {}})],
  resolve: {
    // The Workers runtime module, for the Cloudflare preview hub tests; SvelteKit's `$app` modules,
    // for the SvelteKit component tests.
    alias: {
      'cloudflare:workers': '/test/stubs/cloudflare-workers.ts',
      '$app/state': '/test/stubs/app-state.svelte.js',
      '$app/navigation': '/test/stubs/app-navigation.js',
    },
    conditions: ['browser'],
  },
  test: {include: ['test/**/*.test.ts']},
})
