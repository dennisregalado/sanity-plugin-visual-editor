import {defineEnvVars} from '@sveltejs/kit/env'

/**
 * Read at runtime from the Worker's vars and secrets (`wrangler.jsonc`, `wrangler secret put`), or
 * `.dev.vars` / `.env` in dev. All private: imported from `$app/env/private`.
 */
export const variables = defineEnvVars({
  SANITY_PROJECT_ID: {description: 'The Sanity project ID.'},
  SANITY_DATASET: {description: 'The Sanity dataset.'},
  SANITY_API_READ_TOKEN: {description: 'A Sanity Viewer token: the server reads drafts with it.'},
  SANITY_PREVIEW_SECRET: {
    description: 'Any long random string: the `__sanity_preview` cookie value.',
  },
  VISUAL_EDITOR_SECRET: {
    description: 'Another long random string: signs short-link sessions and live edits.',
  },
  SANITY_API_HOST: {
    description:
      'Optional, for the browser tests in `e2e/` only: a local mock of the Sanity API. Leave unset.',
    schema: (value) => value || undefined,
  },
})
