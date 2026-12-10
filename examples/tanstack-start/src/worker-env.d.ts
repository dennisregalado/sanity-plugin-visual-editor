// The storefront Worker's bindings (`wrangler.jsonc`), as `import {env} from 'cloudflare:workers'`
// sees them. `wrangler types` can generate this instead.
declare namespace Cloudflare {
  interface Env {
    PREVIEW_LINKS: KVNamespace
    PREVIEW_HUB: Fetcher
    SANITY_PROJECT_ID: string
    SANITY_DATASET: string
    SANITY_API_READ_TOKEN?: string
    VISUAL_EDITOR_SECRET?: string
    PREVIEW_HUB_SECRET?: string
  }
}
