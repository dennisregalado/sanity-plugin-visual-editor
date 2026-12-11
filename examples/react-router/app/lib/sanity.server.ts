import {createClient} from '@sanity/client'
import {env} from 'cloudflare:workers'

/** The README's `client`: published, from the CDN. */
export const client = createClient({
  projectId: env.SANITY_PROJECT_ID,
  dataset: env.SANITY_DATASET,
  apiVersion: '2025-02-19',
  useCdn: true,
  perspective: 'published',
})

/** A Viewer token: preview reads drafts with it. Server only (`.server` modules never reach the browser). */
export const token = env.SANITY_API_READ_TOKEN
