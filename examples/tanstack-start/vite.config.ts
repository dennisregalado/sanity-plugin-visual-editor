import {cloudflare} from '@cloudflare/vite-plugin'
import {tanstackStart} from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import {defineConfig} from 'vite'

export default defineConfig({
  plugins: [
    // The server build runs in workerd, in dev too: `cloudflare:workers` bindings, `.dev.vars`.
    cloudflare({viteEnvironment: {name: 'ssr'}}),
    tanstackStart(),
    viteReact(),
  ],
})
