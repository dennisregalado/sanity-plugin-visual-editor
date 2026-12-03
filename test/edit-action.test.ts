import {describe, expect, test} from 'vitest'
import {editActionFor, visualEditorToolFor} from '../src/bar/edit-action'

describe('visualEditorToolFor', () => {
  test('defaults to the Studio plugin’s tool', () => {
    expect(visualEditorToolFor(undefined)).toBe('visual-editor')
    expect(visualEditorToolFor(true)).toBe('visual-editor')
    expect(visualEditorToolFor({})).toBe('visual-editor')
  })

  test('follows a renamed tool, and false turns it off', () => {
    expect(visualEditorToolFor({tool: 'editor'})).toBe('editor')
    expect(visualEditorToolFor(false)).toBeNull()
  })
})

describe('editActionFor', () => {
  const base = {
    signedIn: true,
    visualEditor: undefined,
    panelEnabled: false,
    paneCanOpen: false,
    paneOpen: false,
  }

  test('links to the Visual Editor tool with no options (the Next.js PreviewBarFrame)', () => {
    expect(editActionFor(base)).toBe('tool-link')
  })

  test('shows nothing until signed in', () => {
    expect(editActionFor({...base, signedIn: false})).toBeNull()
  })

  test('no Edit button when the tool link is turned off and there is no pane', () => {
    expect(editActionFor({...base, visualEditor: false})).toBeNull()
  })

  test('a bar with the document pane keeps the pane', () => {
    const pane = {...base, panelEnabled: true, paneCanOpen: true}
    expect(editActionFor(pane)).toBe('site-pane')
    expect(editActionFor({...pane, paneOpen: true})).toBeNull()
    expect(editActionFor({...pane, paneCanOpen: false})).toBeNull()
  })

  test('asking for the tool wins over the pane', () => {
    expect(
      editActionFor({...base, visualEditor: true, panelEnabled: true, paneCanOpen: true}),
    ).toBe('tool-link')
  })
})
