import {createClient} from 'next-sanity'
import {defineLive} from 'next-sanity/live'

export const projectId = process.env.NEXT_PUBLIC_SANITY_PROJECT_ID ?? 'your-project-id'
export const dataset = process.env.NEXT_PUBLIC_SANITY_DATASET ?? 'production'
export const apiVersion = '2025-02-19'
/** Only the browser tests (`e2e/`) set this, to reach their local mock of the Sanity API. */
const apiHost = process.env.SANITY_API_HOST

/** A Viewer token: draft mode reads drafts with it. Server only. */
export const token = process.env.SANITY_API_READ_TOKEN

/** The README's `client`: published, from the CDN. */
export const client = createClient({
  projectId,
  dataset,
  apiVersion,
  useCdn: true,
  perspective: 'published',
  ...(apiHost ? {apiHost, useProjectHostname: false} : {}),
})

/** The README's `sanityFetch` and `SanityLive`: next-sanity's Live Content API helpers. */
export const {sanityFetch, SanityLive} = defineLive({
  client,
  serverToken: token,
  browserToken: token,
})
