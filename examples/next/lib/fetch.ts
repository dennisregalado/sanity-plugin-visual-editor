import {sanityFetch} from './sanity'
import {visualEditor} from './visual-editor'

/** The README's hub-aware fetch helper: reads through the preview hub in draft mode. */
export async function fetchSanity(options: Parameters<typeof sanityFetch>[0]) {
  if (options.perspective !== 'published') {
    const hub = await visualEditor.hub() // null outside draft mode or without a hub
    // next-sanity's `params` may be a promise.
    if (hub) return {data: await hub.query(options.query, (await options.params) ?? {})}
  }
  return sanityFetch(options)
}
