// The storefront Worker's bindings (`wrangler.jsonc`), as `import {env} from 'cloudflare:workers'`
// sees them. `wrangler types` can generate this instead.
declare namespace Cloudflare {
  interface Env {
    PREVIEW_LINKS: KVNamespace
    PREVIEW_HUB: Fetcher
    PREVIEW_HUB_SECRET?: string
  }
}
