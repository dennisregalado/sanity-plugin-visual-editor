import {client, token} from './sanity.server'
import {visualEditor} from './visual-editor.server'

/**
 * The README's fetch helper, for loaders: published content from the CDN; in preview, the
 * request's hub (unsaved Studio edits included), or Sanity in the bar's perspective without one.
 */
export async function fetchSanity<T>(
  args: {request: Request},
  query: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  const {enabled, perspective} = await visualEditor.preview(args)
  if (!enabled) return client.fetch<T>(query, params)
  const hub = await visualEditor.hub(args) // null on Published or without a hub
  if (hub) return hub.query<T>(query, params)
  return client
    .withConfig({token, perspective, useCdn: false, stega: false})
    .fetch<T>(query, params)
}
