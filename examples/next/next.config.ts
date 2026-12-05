import {initOpenNextCloudflareForDev} from '@opennextjs/cloudflare'
import type {NextConfig} from 'next'

const nextConfig: NextConfig = {}

export default nextConfig

// `next dev` only (skipped otherwise): the Worker bindings, the preview hub's service binding and
// the links KV, through Wrangler. Run the hub with `wrangler dev` alongside (see the README).
initOpenNextCloudflareForDev({configPath: './wrangler.dev.jsonc'})
