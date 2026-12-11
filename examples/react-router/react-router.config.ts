import type {Config} from '@react-router/dev/config'

export default {
  ssr: true,
  // Cloudflare's Vite plugin runs the server build in the Workers runtime, as an environment.
  future: {v8_viteEnvironmentApi: true},
} satisfies Config
