import {readFileSync} from 'node:fs'
import {describe, expect, test} from 'vitest'

// The tool can't be rendered here (it needs a running Studio), so this reads its source. Without
// `onReplace`, the pane falls back to an in-place swap that needs a `type` and never moves the
// preview: `replaceCurrent({id})` from a language picker did nothing in 2.3.0.
describe('Visual Editor tool', () => {
  test('passes its replaceCurrent handler to the document pane', () => {
    const source = readFileSync(
      new URL('../src/studio/VisualEditorTool.tsx', import.meta.url),
      'utf8',
    )
    const panel = source.match(/<DocumentPanel\b[\s\S]*?\/>/)?.[0]
    expect(panel, '<DocumentPanel … />').toBeDefined()
    expect(panel).toMatch(/\bonReplace=\{replaceEntry\}/)
  })
})
