// The site Worker's bindings (`wrangler.jsonc`), as `getCloudflareContext().env` and `worker.ts`
// see them. `wrangler types --env-interface CloudflareEnv` can generate this instead.
interface CloudflareEnv {
  PREVIEW_LINKS: KVNamespace
  PREVIEW_HUB: Fetcher
  PREVIEW_HUB_SECRET?: string
  VISUAL_EDITOR_SECRET?: string
  SANITY_API_READ_TOKEN?: string
}
