// @vitest-environment jsdom
import {afterEach, describe, expect, test, vi} from 'vitest'

import {isPreviewBarMessage} from '../src/core/protocol'
import {mountPreviewBarFrame, type PreviewBarHost} from '../src/host'
import {route, type RouterState} from 'sanity/router'

import {studioHomePath, studioHomeState} from '../src/studio/studio-home'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('the tool tells its frame when the Studio hides it', () => {
  test('visibility needs a boolean', () => {
    const message = (visible: unknown) =>
      isPreviewBarMessage({type: 'sanity-visual-editor:visibility', visible})
    expect(message(false)).toBe(true)
    expect(message(true)).toBe(true)
    expect(message('false')).toBe(false)
    expect(isPreviewBarMessage({type: 'sanity-visual-editor:visibility'})).toBe(false)
  })

  test('the framed page hears it from its parent only', () => {
    const seen: boolean[] = []
    const host: PreviewBarHost = mountPreviewBarFrame({
      refresh: () => {},
      navigate: () => {},
      clickToEdit: false,
      onVisibilityChange: (visible) => seen.push(visible),
    })
    const send = (visible: boolean, source: MessageEventSource | null) =>
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {type: 'sanity-visual-editor:visibility', visible},
          origin: window.location.origin,
          source,
        }),
      )
    // In jsdom the parent is the window itself.
    send(false, window)
    send(true, window)
    send(false, null)
    expect(seen).toEqual([false, true])
    host.destroy()
    send(false, window)
    expect(seen).toEqual([false, true])
  })
})

describe('Exit goes back to the default tool as the editor left it', () => {
  const structureState = {tool: 'structure', structure: {panes: [[{id: 'home'}]]}}

  test('the default tool kept mounted: its kept state', () => {
    const tools = [{name: 'structure'}, {name: 'visual-editor'}]
    const kept = new Map([['structure', structureState]])
    expect(studioHomeState(tools, 'visual-editor', kept)).toBe(structureState)
  })

  test('not kept (or the Studio keeps no tools): the root', () => {
    const tools = [{name: 'structure'}, {name: 'visual-editor'}]
    expect(studioHomeState(tools, 'visual-editor', new Map())).toBeNull()
    expect(studioHomeState(tools, 'visual-editor', undefined)).toBeNull()
  })

  test('skips tools the root never resolves to', () => {
    const tools = [
      {name: 'schedules', __internalApplicationType: 'sanity/schedules'},
      {name: 'structure'},
      {name: 'visual-editor'},
    ]
    const kept = new Map<string, object>([
      ['schedules', {tool: 'schedules'}],
      ['structure', structureState],
    ])
    expect(studioHomeState(tools, 'visual-editor', kept)).toBe(structureState)
  })

  test('the Visual Editor as the default tool: the root', () => {
    const tools = [{name: 'visual-editor'}, {name: 'structure'}]
    const kept = new Map([['structure', structureState]])
    expect(studioHomeState(tools, 'visual-editor', kept)).toBeNull()
  })
})

describe('Exit as a URL: the root route, built as the Studio builds it', () => {
  const tools = [
    {name: 'structure', router: route.create('/:id')},
    {name: 'visual-editor', router: route.create('/')},
  ]
  const kept = new Map([['structure', {tool: 'structure', structure: {id: 'home'}}]])

  test('the kept panes, with the perspective picked in the Visual Editor', () => {
    expect(
      studioHomePath(tools, '/studio', 'visual-editor', kept, '?preview=%2F&perspective=rABC'),
    ).toBe('/studio/structure/home?perspective=rABC')
  })

  test('a perspective kept from before gives way to the current one, or none', () => {
    const stale = new Map<string, RouterState>([
      [
        'structure',
        {tool: 'structure', structure: {id: 'home'}, _searchParams: [['perspective', 'rOLD']]},
      ],
    ])
    expect(studioHomePath(tools, '/studio', 'visual-editor', stale, '')).toBe(
      '/studio/structure/home',
    )
  })

  test('nothing kept: null (the root)', () => {
    expect(studioHomePath(tools, '/studio', 'visual-editor', new Map(), '')).toBeNull()
  })
})
