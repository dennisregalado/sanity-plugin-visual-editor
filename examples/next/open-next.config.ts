import {defineCloudflareConfig} from '@opennextjs/cloudflare'

// Draft requests never touch Next's cache, so the example needs no incremental cache. Add one
// (R2 or KV) for published pages: https://opennext.js.org/cloudflare/caching
export default defineCloudflareConfig()
