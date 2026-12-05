import adapter from '@sveltejs/adapter-cloudflare'
import {sveltekit} from '@sveltejs/kit/vite'
import {defineConfig} from 'vite'

export default defineConfig({
  plugins: [
    sveltekit({
      adapter: adapter(),
      // The README's import paths. Kit 3 replaced `$lib` with `#lib` (package.json `imports`) and
      // deprecates `alias`; these keep the README's `$lib/...` and `$sanity/...` imports working.
      alias: {
        $lib: 'src/lib',
        $sanity: 'src/lib/sanity',
      },
    }),
  ],
})
