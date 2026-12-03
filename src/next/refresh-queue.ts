/**
 * One page refresh at a time. The hub sends a burst of changes while an editor types (one per
 * keystroke, sometimes two), and each `router.refresh()` reruns every Server Component: run
 * concurrently, they compete for the same server and all finish late. So a change that arrives
 * while a refresh is in flight only marks the page stale, and one more refresh runs when the
 * current one settles. That one reads the latest state, so nothing is lost.
 *
 * `request()` marks the refresh in flight at once, not on the next render, so changes arriving
 * in the same moment can't each start their own.
 */
export function createRefreshQueue(
  run: () => void,
  {timeoutMs = 5_000}: {timeoutMs?: number} = {},
) {
  let inFlight = false
  let stale = false
  let timer: ReturnType<typeof setTimeout> | undefined

  function request() {
    if (inFlight) {
      stale = true
      return
    }
    inFlight = true
    // Never wait forever: a refresh that never reports back is treated as settled.
    timer = setTimeout(settled, timeoutMs)
    run()
  }

  /** The current refresh committed (or failed): run the pending one, if any. */
  function settled() {
    clearTimeout(timer)
    timer = undefined
    if (!inFlight) return
    inFlight = false
    if (stale) {
      stale = false
      request()
    }
  }

  return {
    request,
    settled,
    get inFlight() {
      return inFlight
    },
    dispose() {
      clearTimeout(timer)
      inFlight = false
      stale = false
    },
  }
}

export type RefreshQueue = ReturnType<typeof createRefreshQueue>
