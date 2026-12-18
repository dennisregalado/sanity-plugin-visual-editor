import {describe, expect, test, vi} from 'vitest'
import type {PanelEntry} from '../src/bar/DocumentPanel'
import {
  previewPath,
  replacePaneEntry,
  replaceStackEntry,
  type ReplaceDependencies,
  type ReplaceState,
} from '../src/studio/replace-current'

const page: PanelEntry = {id: 'page-en', type: 'page', params: {}}
const author: PanelEntry = {id: 'author-en', type: 'author', params: {path: 'name'}}

/** A tool's state and dependencies, with the stack applied as the tool applies it. */
function harness(
  initial: ReplaceState,
  overrides: Partial<Omit<ReplaceDependencies, 'getState' | 'setStack'>> = {},
) {
  const state = {...initial}
  const navigations: {path: string; entry: PanelEntry}[] = []
  const dependencies: ReplaceDependencies = {
    getState: () => state,
    resolveType: vi.fn(async () => 'page'),
    resolveLocation: vi.fn(async (id: string) => `/${id.replace(/^page-/, '')}`),
    navigatePreview: (path, entry) => navigations.push({path, entry}),
    setStack: (update) => {
      state.stack = update(state.stack)
    },
    ...overrides,
  }
  return {state, navigations, dependencies}
}

describe('replaceCurrent on the page’s document', () => {
  test('moves the preview to the new document’s first location, leaving the pane to follow', async () => {
    const {state, navigations, dependencies} = harness({
      stack: [page],
      mainDocumentId: 'page-en',
      path: '/en',
    })
    await replacePaneEntry(0, {id: 'page-fr', type: 'page', params: {lang: 'fr'}}, dependencies)

    expect(dependencies.resolveLocation).toHaveBeenCalledWith('page-fr', 'page')
    expect(navigations).toEqual([
      {path: '/fr', entry: {id: 'page-fr', type: 'page', params: {lang: 'fr'}}},
    ])
    // The pane isn't touched: the page's main document swaps it once the preview gets there.
    expect(state.stack).toEqual([page])
  })

  test('looks the type up when the request has none, and uses published ids', async () => {
    const {navigations, dependencies} = harness({
      stack: [page],
      mainDocumentId: 'page-en',
      path: '/en',
    })
    await replacePaneEntry(0, {id: 'drafts.page-fr'}, dependencies)

    expect(dependencies.resolveType).toHaveBeenCalledWith('page-fr')
    expect(navigations).toEqual([{path: '/fr', entry: {id: 'page-fr', type: 'page', params: {}}}])
  })

  test('replaces the entry in place when the document has no location', async () => {
    const {state, navigations, dependencies} = harness(
      {stack: [page], mainDocumentId: 'page-en', path: '/en'},
      {resolveLocation: vi.fn(async () => null)},
    )
    await replacePaneEntry(0, {id: 'page-fr', type: 'page'}, dependencies)

    expect(navigations).toEqual([])
    expect(state.stack).toEqual([{id: 'page-fr', type: 'page', params: {}}])
  })

  test('replaces in place when the document’s page is the page already shown', async () => {
    const {state, navigations, dependencies} = harness(
      {stack: [page], mainDocumentId: 'page-en', path: '/en'},
      {resolveLocation: vi.fn(async () => '/en')},
    )
    await replacePaneEntry(0, {id: 'page-fr', type: 'page'}, dependencies)

    expect(navigations).toEqual([])
    expect(state.stack).toEqual([{id: 'page-fr', type: 'page', params: {}}])
  })

  test('drops the request when the stack moved on while the location resolved', async () => {
    let finish: (path: string) => void = () => {}
    const {state, navigations, dependencies} = harness(
      {stack: [page], mainDocumentId: 'page-en', path: '/en'},
      {resolveLocation: () => new Promise((resolve) => (finish = resolve))},
    )
    const done = replacePaneEntry(0, {id: 'page-fr', type: 'page'}, dependencies)
    await Promise.resolve()
    // The editor browsed to another page meanwhile.
    const other = {id: 'page-about', type: 'page', params: {}}
    state.stack = [other]
    state.mainDocumentId = 'page-about'
    finish('/fr')
    await done

    expect(navigations).toEqual([])
    expect(state.stack).toEqual([other])
  })
})

describe('replaceCurrent on any other entry', () => {
  test('swaps a document stacked above the page in place, without moving the preview', async () => {
    const {state, navigations, dependencies} = harness({
      stack: [page, author],
      mainDocumentId: 'page-en',
      path: '/en',
    })
    await replacePaneEntry(1, {id: 'author-fr', type: 'author'}, dependencies)

    expect(dependencies.resolveLocation).not.toHaveBeenCalled()
    expect(navigations).toEqual([])
    expect(state.stack).toEqual([page, {id: 'author-fr', type: 'author', params: {}}])
  })

  test('swaps a root entry that isn’t the page’s document (a singleton from the bar) in place', async () => {
    const settings: PanelEntry = {id: 'settings', type: 'settings', params: {}}
    const {state, navigations, dependencies} = harness({
      stack: [settings],
      mainDocumentId: 'page-en',
      path: '/en',
    })
    await replacePaneEntry(0, {id: 'settings-fr', type: 'settings'}, dependencies)

    expect(dependencies.resolveLocation).not.toHaveBeenCalled()
    expect(navigations).toEqual([])
    expect(state.stack).toEqual([{id: 'settings-fr', type: 'settings', params: {}}])
  })

  test('does nothing when the type can’t be found', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const {state, dependencies} = harness(
      {stack: [page, author], mainDocumentId: 'page-en', path: '/en'},
      {resolveType: vi.fn(async () => undefined)},
    )
    await replacePaneEntry(1, {id: 'missing'}, dependencies)

    expect(state.stack).toEqual([page, author])
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})

describe('replaceStackEntry', () => {
  test('keeps the stack when the entry changed', () => {
    const next = {id: 'author-fr', type: 'author', params: {}}
    expect(replaceStackEntry([page, author], 1, 'author-en', next)).toEqual([page, next])
    expect(replaceStackEntry([page], 1, 'author-en', next)).toEqual([page])
  })
})

describe('previewPath', () => {
  const origin = 'https://shop.example'
  test('takes root-relative paths and URLs on the site', () => {
    expect(previewPath('/fr/about?x=1#top', origin)).toBe('/fr/about?x=1#top')
    expect(previewPath('https://shop.example/fr/about', origin)).toBe('/fr/about')
  })
  test('refuses other sites and unsafe paths', () => {
    expect(previewPath('https://elsewhere.example/fr', origin)).toBeNull()
    expect(previewPath('//elsewhere.example/fr', origin)).toBeNull()
    expect(previewPath('fr/about', origin)).toBeNull()
  })
})
