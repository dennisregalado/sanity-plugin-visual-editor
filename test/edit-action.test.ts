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
  const base = {
    signedIn: true,
    visualEditor: undefined,
    tool: 'visual-editor',
    panelEnabled: false,
    paneCanOpen: false,
    paneOpen: false,
  }

  test('links to the Visual Editor tool with no client options (any framework)', () => {
    expect(editActionFor(base)).toBe('tool-link')
  })

  test('shows nothing until signed in', () => {
    expect(editActionFor({...base, signedIn: false})).toBeNull()
  })

  test('no Edit button when the tool link is off and there is no pane', () => {
    expect(editActionFor({...base, visualEditor: false, tool: null})).toBeNull()
    expect(editActionFor({...base, tool: null})).toBeNull()
  })

  test('a bar with the document pane keeps the pane', () => {
    const pane = {...base, panelEnabled: true, paneCanOpen: true}
    expect(editActionFor(pane)).toBe('site-pane')
    expect(editActionFor({...pane, paneOpen: true})).toBeNull()
    expect(editActionFor({...pane, paneCanOpen: false})).toBeNull()
  })

  test('a server tool name alone does not replace the pane', () => {
    const pane = {...base, tool: 'editor', panelEnabled: true, paneCanOpen: true}
    expect(editActionFor(pane)).toBe('site-pane')
  })

  test('asking for the tool on the client wins over the pane', () => {
    expect(
      editActionFor({...base, visualEditor: true, panelEnabled: true, paneCanOpen: true}),
    ).toBe('tool-link')
  })
})
