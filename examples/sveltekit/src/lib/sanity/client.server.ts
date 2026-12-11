import {
  SANITY_API_HOST,
  SANITY_API_READ_TOKEN,
  SANITY_DATASET,
  SANITY_PROJECT_ID,
  SANITY_PREVIEW_SECRET,
} from '$app/env/private'
import {createClient} from '@sanity/sveltekit'
import {handlePreviewMode} from '@sanity/sveltekit/preview'

/** The server's Sanity client: it holds the read token, so it never reaches the browser. */
export const serverClient = createClient({
  projectId: SANITY_PROJECT_ID,
  dataset: SANITY_DATASET,
  apiVersion: '2025-02-19',
  useCdn: true,
  token: SANITY_API_READ_TOKEN,
  // Only the browser tests (`e2e/`) set this, to reach their local mock of the Sanity API.
  ...(SANITY_API_HOST ? {apiHost: SANITY_API_HOST, useProjectHostname: false} : {}),
})

/**
 * The README's `handleSanity`: `@sanity/sveltekit`'s preview mode (`/preview/enable`, the
 * `__sanity_preview` cookie and `event.locals.sanity`). Its secret is the Visual Editor's `secret`.
 */
export const handleSanity = handlePreviewMode({
  client: serverClient,
  preview: {secret: SANITY_PREVIEW_SECRET},
})
