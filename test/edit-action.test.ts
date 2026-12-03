import {describe, expect, test} from 'vitest'
import {editActionFor, visualEditorToolFor} from '../src/bar/edit-action'
import {DEFAULT_VISUAL_EDITOR_TOOL} from '../src/core/protocol'

describe('visualEditorToolFor', () => {
  test('defaults to the Studio plugin’s tool', () => {
    expect(DEFAULT_VISUAL_EDITOR_TOOL).toBe('visual-editor')
    expect(visualEditorToolFor(undefined)).toBe('visual-editor')
    expect(visualEditorToolFor(true)).toBe('visual-editor')
    expect(visualEditorToolFor({})).toBe('visual-editor')
  })

  test('follows the server’s tool name, from the bar’s data', () => {
    expect(visualEditorToolFor(undefined, 'editor')).toBe('editor')
    expect(visualEditorToolFor(true, 'editor')).toBe('editor')
    expect(visualEditorToolFor({}, 'editor')).toBe('editor')
    // Data from an older server, or built by hand, has no name: the default.
    expect(visualEditorToolFor(undefined, undefined)).toBe('visual-editor')
  })

  test('the server can turn the link off', () => {
    expect(visualEditorToolFor(undefined, null)).toBeNull()
  })

  test('the client option overrides the server', () => {
    expect(visualEditorToolFor({tool: 'other'}, 'editor')).toBe('other')
    expect(visualEditorToolFor(false, 'editor')).toBeNull()
    expect(visualEditorToolFor(true, null)).toBe('visual-editor')
    expect(visualEditorToolFor({tool: 'other'}, null)).toBe('other')
  })
})

describe('editActionFor', () => {
  test('links to the Visual Editor tool for signed-in editors (any framework)', () => {
    expect(editActionFor({signedIn: true, tool: 'visual-editor'})).toBe('tool-link')
    expect(editActionFor({signedIn: true, tool: 'editor'})).toBe('tool-link')
  })

  test('shows nothing until signed in', () => {
    expect(editActionFor({signedIn: false, tool: 'visual-editor'})).toBeNull()
  })

  test('no Edit button when the tool link is off', () => {
    expect(editActionFor({signedIn: true, tool: null})).toBeNull()
  })
})
