import {describe, expect, test} from 'vitest'
import {readPreviewBarPosition} from '../src/core/protocol'

describe('readPreviewBarPosition', () => {
  test('top only when the frame URL says so', () => {
    expect(readPreviewBarPosition('?position=top')).toBe('top')
    expect(readPreviewBarPosition('')).toBe('bottom')
    expect(readPreviewBarPosition('?position=left')).toBe('bottom')
  })
})
