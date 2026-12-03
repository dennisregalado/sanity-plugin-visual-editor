import {describe, expect, test} from 'vitest'
import {isPreviewBarMessage} from '../src/core/protocol'

describe('isPreviewBarMessage', () => {
  test('accepts the three bar messages', () => {
    expect(isPreviewBarMessage({type: 'sanity-visual-editor:ready'})).toBe(true)
    expect(isPreviewBarMessage({type: 'sanity-visual-editor:hide'})).toBe(true)
    expect(isPreviewBarMessage({type: 'sanity-visual-editor:path', path: '/products/a?b=1'})).toBe(
      true,
    )
  })

  test('rejects other shapes, including the legacy bare string', () => {
    for (const data of [
      'hide-preview-bar',
      null,
      undefined,
      42,
      {},
      {type: 'hide-preview-bar'},
      {type: 'sanity-visual-editor:path'},
      {type: 'sanity-visual-editor:path', path: 7},
    ]) {
      expect(isPreviewBarMessage(data)).toBe(false)
    }
  })

  test('rejects a path that is not same-site absolute', () => {
    expect(
      isPreviewBarMessage({type: 'sanity-visual-editor:path', path: 'https://evil.test/'}),
    ).toBe(false)
    expect(isPreviewBarMessage({type: 'sanity-visual-editor:path', path: 'products/a'})).toBe(false)
    expect(isPreviewBarMessage({type: 'sanity-visual-editor:path', path: '//evil.test/'})).toBe(
      false,
    )
  })

  test('accepts live-status transport states only', () => {
    for (const status of ['connected', 'polling', 'offline'] as const) {
      expect(isPreviewBarMessage({type: 'sanity-visual-editor:live-status', status})).toBe(true)
    }
    for (const data of [
      {type: 'sanity-visual-editor:live-status'},
      {type: 'sanity-visual-editor:live-status', status: 'degraded'},
      {type: 'sanity-visual-editor:live-status', status: 1},
    ]) {
      expect(isPreviewBarMessage(data)).toBe(false)
    }
  })

  test('the site bar has no document pane: its pane messages are gone', () => {
    expect(isPreviewBarMessage({type: 'sanity-visual-editor:pane'})).toBe(false)
    expect(
      isPreviewBarMessage({
        type: 'sanity-visual-editor:panel',
        open: true,
        width: 420,
        side: 'left',
      }),
    ).toBe(false)
  })
})
