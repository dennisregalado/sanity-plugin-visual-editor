import type {PreviewHub} from './preview-hub'

/**
 * A hub whose `query` falls back to `read` (a direct Sanity read in the same perspective) when the
 * hub can't answer: unreachable, timed out, or failing. A preview page then renders from Sanity,
 * a little behind unsaved edits, instead of failing. Everything else passes through.
 */
export function withHubFallback(
  hub: PreviewHub,
  read: (query: string, params: Record<string, unknown>) => Promise<unknown>,
): PreviewHub {
  let warned = 0
  return {
    ...hub,
    async query<T = unknown>(query: string, params: Record<string, unknown> = {}, label?: string) {
      try {
        return await hub.query<T>(query, params, label)
      } catch (error) {
        // One line a minute at most: every query of every render would say the same.
        if (Date.now() - warned > 60_000) {
          warned = Date.now()
          console.warn('sanity-visual-editor: preview hub failed; reading Sanity directly', error)
        }
        return (await read(query, params)) as T
      }
    },
  }
}
