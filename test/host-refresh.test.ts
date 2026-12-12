// @vitest-environment jsdom
import {afterEach, describe, expect, test, vi} from 'vitest'

import {mountPreviewBarFrame, mountPreviewBarHost, type PreviewBarHost} from '../src/host'
import {coalesceRefresh} from '../src/host/refresh'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** A refresh whose runs the test settles by hand. */
function controlledRun() {
  const settles: (() => void)[] = []
  const run = vi.fn(() => new Promise<void>((resolve) => settles.push(resolve)))
  return {run, settle: (index: number) => settles[index]()}
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('coalesceRefresh', () => {
  test('a burst runs one refresh now and one after it settles, never two at once', async () => {
    const {run, settle} = controlledRun()
    const refresh = coalesceRefresh(run)
    const first = refresh()
    const during = [refresh(), refresh(), refresh()]
    await flush()
    expect(run).toHaveBeenCalledTimes(1)

    settle(0)
    await first
    await flush()
    // The trailing refresh, shared by every request made while the first ran.
    expect(run).toHaveBeenCalledTimes(2)
    let resolved = 0
    for (const promise of during) void promise.then(() => resolved++)
    await flush()
    expect(resolved).toBe(0)

    settle(1)
    await Promise.all(during)
    expect(resolved).toBe(3)
    await flush()
    expect(run).toHaveBeenCalledTimes(2)
  })

  test('a request resolves only once a refresh that started after it has settled', async () => {
    const {run, settle} = controlledRun()
    const refresh = coalesceRefresh(run)
    void refresh()
    await flush()
    const later = refresh()
    let done = false
    void later.then(() => (done = true))
    settle(0)
    await flush()
    // The first refresh started before `later`: not enough.
    expect(done).toBe(false)
    settle(1)
    await later
    expect(done).toBe(true)
  })

  test('requests after everything settled start a new refresh at once', async () => {
    const {run, settle} = controlledRun()
    const refresh = coalesceRefresh(run)
    const first = refresh()
    await flush()
    settle(0)
    await first
    void refresh()
    await flush()
    expect(run).toHaveBeenCalledTimes(2)
  })

  test('a refresh that never settles lets the next one start after the timeout', async () => {
    vi.useFakeTimers()
    const run = vi.fn(() => new Promise<void>(() => {}))
    const refresh = coalesceRefresh(run, {timeoutMs: 1_000})
    void refresh()
    void refresh()
    await vi.advanceTimersByTimeAsync(999)
    expect(run).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(run).toHaveBeenCalledTimes(2)
  })

  test('a failing refresh is reported and never rejects', async () => {
    const onError = vi.fn()
    const refresh = coalesceRefresh(
      () => {
        throw new Error('boom')
      },
      {onError},
    )
    await expect(refresh()).resolves.toBeUndefined()
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({message: 'boom'}))
  })

  test('a refresh that returns at once still runs one at a time', async () => {
    const run = vi.fn()
    const refresh = coalesceRefresh(run)
    await Promise.all([refresh(), refresh(), refresh()])
    expect(run).toHaveBeenCalledTimes(2)
  })
})

describe('the host answers `refresh` once the page has refreshed', () => {
  let host: PreviewBarHost | undefined
  afterEach(() => {
    host?.destroy()
    host = undefined
    document.body.innerHTML = ''
  })

  function fromParent(data: unknown) {
    window.dispatchEvent(
      new MessageEvent('message', {data, origin: window.location.origin, source: window}),
    )
  }

  test('in the Studio frame: `refreshed` after the refresh settles, bursts coalesced', async () => {
    const posted: unknown[] = []
    vi.spyOn(window.parent, 'postMessage').mockImplementation((message: unknown) => {
      posted.push(message)
    })
    const refreshed = () =>
      posted.filter((m) => (m as {type: string}).type === 'sanity-visual-editor:refreshed').length
    const {run, settle} = controlledRun()
    host = mountPreviewBarFrame({refresh: run, navigate: () => {}, clickToEdit: false})

    fromParent({type: 'sanity-visual-editor:refresh'})
    await flush()
    expect(run).toHaveBeenCalledTimes(1)
    // Live changes while the bar's refresh runs.
    void host.refresh()
    void host.refresh()
    fromParent({type: 'sanity-visual-editor:refresh'})
    await flush()
    expect(run).toHaveBeenCalledTimes(1)
    expect(refreshed()).toBe(0)

    settle(0)
    await flush()
    expect(refreshed()).toBe(1)
    expect(run).toHaveBeenCalledTimes(2)
    settle(1)
    await flush()
    expect(refreshed()).toBe(2)
    expect(run).toHaveBeenCalledTimes(2)
  })

  test('in the top window: `refreshed` to the bar after the refresh settles', async () => {
    const {run, settle} = controlledRun()
    host = mountPreviewBarHost({refresh: run, navigate: () => {}})
    const frame = document.querySelector('iframe')!
    const posted: unknown[] = []
    vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation((message: unknown) => {
      posted.push(message)
    })
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {type: 'sanity-visual-editor:refresh'},
        origin: window.location.origin,
        source: frame.contentWindow,
      }),
    )
    void host.refresh()
    await flush()
    expect(run).toHaveBeenCalledTimes(1)
    expect(posted).toEqual([])
    settle(0)
    await flush()
    expect(posted).toEqual([{type: 'sanity-visual-editor:refreshed'}])
    // The live refresh made while it ran.
    expect(run).toHaveBeenCalledTimes(2)
    settle(1)
  })
})
