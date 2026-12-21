import type {Workspace} from 'sanity'
import {describe, expect, test} from 'vitest'

import {paneWorkspaceFor} from '../src/studio/pane-workspace'

const picker = () => null
const workspace = {
  name: 'default',
  basePath: '/studio',
  document: {
    actions: () => [],
    unstable_languageFilter: () => [picker],
  },
} as unknown as Workspace

const languages = [
  {id: 'en', title: 'English', prefix: ''},
  {id: 'fr', title: 'French', prefix: '/fr'},
]

describe("the tool's document pane", () => {
  test("leaves out the header's language filter while the bar shows the market picker", () => {
    const pane = paneWorkspaceFor(workspace, languages)
    expect(pane.document.unstable_languageFilter({} as never)).toEqual([])
    // Everything else is the Studio's
    expect(pane.basePath).toBe('/studio')
    expect(pane.document.actions).toBe(workspace.document.actions)
    expect(workspace.document.unstable_languageFilter({} as never)).toEqual([picker])
  })

  test('keeps it without the market picker', () => {
    expect(paneWorkspaceFor(workspace, null)).toBe(workspace)
    expect(paneWorkspaceFor(workspace, [])).toBe(workspace)
  })
})
