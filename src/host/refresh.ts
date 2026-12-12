/**
 * A refresh that runs at most once at a time. The hub sends a change per keystroke (sometimes two)
 * while an editor types, and the bar asks for a refresh when the perspective changes. Run
 * concurrently, those refreshes compete for the same server, a router may discard each one when
 * the next starts (so nothing shows until typing stops), and they all finish late.
 *
 * So a request that arrives while a refresh runs waits for it, and one more refresh then runs for
 * every request that arrived meanwhile. That one reads the latest state, so nothing is lost. Each
 * request's promise resolves once a refresh that started after it has settled: when it resolves,
 * the page shows data at least as new as the request.
 *
 * `run` should return a promise that settles once the new data is on the page (SvelteKit's
 * `refreshAll`, React Router's `revalidate`, TanStack Router's `invalidate({sync: true})`). A
 * `run` that returns at once still works, without the guarantee. A refresh that never settles is
 * treated as settled after `timeoutMs`, so later ones are never held back for good.
 */

/** How long a refresh may run before the next one is allowed to start anyway. */
export const REFRESH_TIMEOUT_MS = 5_000

export type CoalesceRefreshOptions = {
  /** Default {@link REFRESH_TIMEOUT_MS}. */
  timeoutMs?: number
  /** Called when `run` throws or rejects. Default: logged to the console. */
  onError?: (error: unknown) => void
}

/** Returns `request`: start a refresh, or join the one that runs next. Never rejects. */
export function coalesceRefresh(
  run: () => unknown,
  options: CoalesceRefreshOptions = {},
): () => Promise<void> {
  const timeoutMs = options.timeoutMs ?? REFRESH_TIMEOUT_MS
  const onError =
    options.onError ?? ((error: unknown) => console.error('Visual Editor: refresh failed', error))
  /** The refresh running now. */
  let running: Promise<void> | null = null
  /** The refresh that runs once `running` settles, shared by every request made meanwhile. */
  let next: Promise<void> | null = null

  const once = () =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs)
      const done = () => {
        clearTimeout(timer)
        resolve()
      }
      Promise.resolve()
        .then(run)
        .then(done, (error) => {
          onError(error)
          done()
        })
    })

  const request = (): Promise<void> => {
    if (!running) {
      const current: Promise<void> = once().then(() => {
        if (running === current) running = null
      })
      running = current
      return current
    }
    next ??= running.then(() => {
      next = null
      return request()
    })
    return next
  }

  return request
}
