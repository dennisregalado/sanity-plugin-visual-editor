// The site Worker's bindings (`wrangler.jsonc`), as `import {env} from 'cloudflare:workers'` and
// `workers/app.ts` see them. `wrangler types` can generate this instead.
declare namespace Cloudflare {
  interface Env {
    SANITY_PROJECT_ID: string
    SANITY_DATASET: string
    SANITY_API_READ_TOKEN?: string
    VISUAL_EDITOR_SECRET?: string
    PREVIEW_LINKS: KVNamespace
    PREVIEW_HUB: Fetcher
    PREVIEW_HUB_SECRET?: string
  }
}
interface Env extends Cloudflare.Env {}
