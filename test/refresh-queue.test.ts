import {afterEach, describe, expect, test, vi} from 'vitest'

import {createRefreshQueue} from '../src/next/refresh-queue'

afterEach(() => vi.useRealTimers())

describe('createRefreshQueue', () => {
  test('a burst of changes runs one refresh now and one after it settles', () => {
    const run = vi.fn()
    const queue = createRefreshQueue(run)
    // Three changes in the same moment, before any render: only the first starts a refresh.
    queue.request()
    queue.request()
    queue.request()
    expect(run).toHaveBeenCalledTimes(1)
    expect(queue.inFlight).toBe(true)

    queue.settled()
    expect(run).toHaveBeenCalledTimes(2)
    queue.settled()
    expect(run).toHaveBeenCalledTimes(2)
    expect(queue.inFlight).toBe(false)
  })

  test('settling with nothing pending runs nothing; a settle without a refresh is ignored', () => {
    const run = vi.fn()
    const queue = createRefreshQueue(run)
    queue.settled()
    expect(run).not.toHaveBeenCalled()
    queue.request()
    queue.settled()
    expect(run).toHaveBeenCalledTimes(1)
    queue.request()
    expect(run).toHaveBeenCalledTimes(2)
  })

  test('a refresh that never reports back is treated as settled after the timeout', () => {
    vi.useFakeTimers()
    const run = vi.fn()
    const queue = createRefreshQueue(run, {timeoutMs: 1_000})
    queue.request()
    queue.request()
    vi.advanceTimersByTime(999)
    expect(run).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    expect(run).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(1_000)
    expect(run).toHaveBeenCalledTimes(2)
    expect(queue.inFlight).toBe(false)
  })

  test('dispose drops the pending refresh and the timer', () => {
    vi.useFakeTimers()
    const run = vi.fn()
    const queue = createRefreshQueue(run, {timeoutMs: 1_000})
    queue.request()
    queue.request()
    queue.dispose()
    vi.advanceTimersByTime(5_000)
    expect(run).toHaveBeenCalledTimes(1)
    queue.request()
    expect(run).toHaveBeenCalledTimes(2)
  })
})
