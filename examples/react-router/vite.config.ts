import {cloudflare} from '@cloudflare/vite-plugin'
import {reactRouter} from '@react-router/dev/vite'
import {defineConfig} from 'vite'

export default defineConfig({
  // The server build runs in workerd, in dev too: `workers/app.ts` is the Worker's entry.
  plugins: [cloudflare({viteEnvironment: {name: 'ssr'}}), reactRouter()],
})
