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
  const {client, hub} = await visualEditor.preview(args)
  return hub ? hub.query<T>(query, params) : client.fetch<T>(query, params)
}
