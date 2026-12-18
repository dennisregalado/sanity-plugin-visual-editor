// @vitest-environment jsdom
import {act, type Context, createContext, type ReactNode, useContext} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest'
import {
  DocumentPanel,
  type PanelEntry,
  routerPanesFor,
  type StructureModule,
} from '../src/bar/DocumentPanel'

;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

type RouterValue = {
  groupIndex: number
  siblingIndex: number
  routerPanesState: {id: string; params: Record<string, string | undefined>}[][]
  replaceCurrent: (request: {id: string; type?: string; params?: Record<string, string>}) => void
}

const PaneRouterContext = createContext<unknown>(null)
let router: RouterValue | null = null

/** The Studio's pieces: the document pane only reads the pane router, as a plugin would. */
const structure: StructureModule = {
  DocumentPane: function DocumentPane() {
    router = useContext(PaneRouterContext as Context<RouterValue>)
    return null
  },
  PaneLayout: ({children}: {children?: ReactNode}) => <>{children}</>,
  PaneRouterContext,
  StructureToolProvider: ({children}: {children?: ReactNode}) => <>{children}</>,
}

const page: PanelEntry = {id: 'page-en', type: 'page', params: {}}
const author: PanelEntry = {id: 'author-en', type: 'author', params: {path: 'name'}}

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  router = null
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function renderPanel(props: Partial<Parameters<typeof DocumentPanel>[0]> & {stack: PanelEntry[]}) {
  act(() =>
    root.render(
      <DocumentPanel
        structure={structure}
        onChange={() => {}}
        onIntent={() => {}}
        fallback={null}
        {...props}
      />,
    ),
  )
}

describe('the pane router', () => {
  test('gives routerPanesState in the Structure tool’s shape, pointing at the shown pane', () => {
    renderPanel({stack: [page, author]})

    expect(router!.routerPanesState).toEqual([
      [{id: 'page-en', params: {}}],
      [{id: 'author-en', params: {path: 'name'}}],
    ])
    expect(router!.groupIndex).toBe(1)
    expect(router!.siblingIndex).toBe(0)
    // How plugins tell a pane opened by document ID.
    expect(router!.routerPanesState[router!.groupIndex]![router!.siblingIndex]!.id).toBe(
      'author-en',
    )
  })

  test('the page’s document is group 0', () => {
    renderPanel({stack: [page]})
    expect(router!.routerPanesState).toEqual([[{id: 'page-en', params: {}}]])
    expect(router!.groupIndex).toBe(0)
  })

  test('replaceCurrent goes to onReplace with the shown entry’s index', () => {
    const onReplace = vi.fn()
    renderPanel({stack: [page, author], onReplace})
    router!.replaceCurrent({id: 'author-fr', params: {lang: 'fr'}})
    expect(onReplace).toHaveBeenCalledWith(1, {id: 'author-fr', params: {lang: 'fr'}})

    renderPanel({stack: [page], onReplace})
    router!.replaceCurrent({id: 'page-fr', type: 'page'})
    expect(onReplace).toHaveBeenLastCalledWith(0, {id: 'page-fr', type: 'page'})
  })

  test('without onReplace, replaceCurrent swaps the entry in place', () => {
    const onChange = vi.fn()
    renderPanel({stack: [page, author], onChange})
    router!.replaceCurrent({id: 'author-fr', type: 'author'})
    expect(onChange).toHaveBeenCalledWith([page, {id: 'author-fr', type: 'author', params: {}}])
  })
})

test('routerPanesFor: one group per stack entry', () => {
  expect(routerPanesFor([])).toEqual([])
  expect(routerPanesFor([page, author])).toEqual([
    [{id: 'page-en', params: {}}],
    [{id: 'author-en', params: {path: 'name'}}],
  ])
})
