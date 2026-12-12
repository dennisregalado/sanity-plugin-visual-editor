// @vitest-environment jsdom
import {act, createContext, useContext} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {createMemoryRouter, Outlet, RouterProvider} from 'react-router'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import type {ConnectVisualEditorOptions, PreviewChange} from '../src/host'
import {PreviewBarFrame, VisualEditor, type VisualEditorProps} from '../src/react-router/client'

type FakeHost = {
  options: ConnectVisualEditorOptions
  paths: string[]
  destroyed: number
  setPath(path: string): void
  setLiveStatus(): void
  destroy(): void
}

const hosts: FakeHost[] = []
const imported = vi.fn()

vi.mock('../src/host', () => {
  imported()
  return {
    connectVisualEditor: vi.fn((options: ConnectVisualEditorOptions) => {
      const host: FakeHost = {
        options,
        paths: [],
        destroyed: 0,
        setPath(path) {
          host.paths.push(path)
        },
        setLiveStatus() {},
        destroy() {
          host.destroyed++
        },
      }
      hosts.push(host)
      return host
    }),
  }
})

const bar = vi.hoisted(() => ({
  mounted: [] as {element: HTMLElement; data: unknown}[],
  unmounted: 0,
}))
vi.mock('#visual-editor-bar', () => ({
  mountPreviewBar: (element: HTMLElement, data: unknown) => {
    bar.mounted.push({element, data})
    return () => {
      bar.unmounted++
    }
  },
}))

const change: PreviewChange = {keys: ['k'], results: {}, labels: {}}

/** The host's one-at-a-time refresh, as `connectVisualEditor` hands it to `onLiveChange`. */
const liveRefresh = (host: FakeHost) => async () => {
  await host.options.refresh()
}

const Props = createContext<VisualEditorProps>({enabled: false})

function RootRoute() {
  return (
    <>
      <VisualEditor {...useContext(Props)} />
      <Outlet />
    </>
  )
}

let container: HTMLDivElement
let root: Root
let loads: number
let router: ReturnType<typeof createMemoryRouter>

function setup(initial = '/') {
  loads = 0
  router = createMemoryRouter(
    [
      {
        path: '/',
        id: 'root',
        loader: () => ++loads,
        Component: RootRoute,
        HydrateFallback: () => null,
        children: [
          {index: true, Component: () => <p>home</p>},
          {path: 'about', Component: () => <p>about</p>},
        ],
      },
    ],
    {initialEntries: [initial]},
  )
}

async function render(props: VisualEditorProps) {
  await act(async () => {
    root.render(
      <Props.Provider value={props}>
        <RouterProvider router={router} />
      </Props.Provider>,
    )
  })
}

async function mountedHost(count = 1) {
  await vi.waitFor(() => expect(hosts).toHaveLength(count))
  return hosts[count - 1]!
}

beforeEach(() => {
  ;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true
  hosts.length = 0
  imported.mockClear()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  setup()
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe('<VisualEditor> (react-router/client)', () => {
  it('imports and mounts nothing when disabled', async () => {
    await render({enabled: false})
    await vi.waitFor(() => expect(container.textContent).toBe('home'))
    // Give a dynamic import a chance to land if one had started.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(imported).not.toHaveBeenCalled()
    expect(hosts).toHaveLength(0)
  })

  it('passes basePath, position and live to connectVisualEditor', async () => {
    await render({enabled: true, basePath: '/__bar', position: 'top', live: false})
    const host = await mountedHost()
    expect(host.options).toMatchObject({
      enabled: true,
      basePath: '/__bar',
      position: 'top',
      live: false,
    })
    expect(host.options.refresh).toBeTypeOf('function')
    expect(host.options.navigate).toBeTypeOf('function')
    expect(host.options.onLiveChange).toBeTypeOf('function')
  })

  it('sets the initial path once mounted', async () => {
    setup('/about?draft=1')
    await render({enabled: true})
    const host = await mountedHost()
    await vi.waitFor(() => expect(host.paths).toEqual(['/about?draft=1']))
  })

  it('refresh revalidates loaders', async () => {
    await render({enabled: true})
    const host = await mountedHost()
    await vi.waitFor(() => expect(loads).toBe(1))
    await act(async () => {
      await host.options.refresh!()
    })
    await vi.waitFor(() => expect(loads).toBe(2))
  })

  it('onLiveChange revalidates loaders by default', async () => {
    await render({enabled: true})
    const host = await mountedHost()
    await vi.waitFor(() => expect(loads).toBe(1))
    await act(async () => host.options.onLiveChange!(change, liveRefresh(host)))
    await vi.waitFor(() => expect(loads).toBe(2))
  })

  it('onLiveChange calls the prop instead of revalidating when given', async () => {
    const onLiveChange = vi.fn()
    await render({enabled: true, onLiveChange})
    const host = await mountedHost()
    await vi.waitFor(() => expect(loads).toBe(1))
    await act(async () => host.options.onLiveChange!(change, liveRefresh(host)))
    expect(onLiveChange).toHaveBeenCalledWith(change, expect.any(Function))
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(loads).toBe(1)
  })

  it('navigate option drives the router', async () => {
    await render({enabled: true})
    const host = await mountedHost()
    await act(async () => host.options.navigate!('/about?x=1'))
    await vi.waitFor(() => expect(container.textContent).toBe('about'))
    expect(router.state.location.pathname + router.state.location.search).toBe('/about?x=1')
  })

  it('calls setPath with path and search after client-side navigation', async () => {
    await render({enabled: true})
    const host = await mountedHost()
    await vi.waitFor(() => expect(host.paths).toEqual(['/']))
    await act(async () => router.navigate('/about?draft=1'))
    await vi.waitFor(() => expect(host.paths).toEqual(['/', '/about?draft=1']))
    await act(async () => router.navigate('/about?draft=2'))
    await vi.waitFor(() => expect(host.paths.at(-1)).toBe('/about?draft=2'))
  })

  it('destroys the host on unmount', async () => {
    await render({enabled: true})
    const host = await mountedHost()
    await act(async () => root.unmount())
    expect(host.destroyed).toBe(1)
    // afterEach unmounts again; give it a fresh root.
    root = createRoot(container)
  })

  it('destroys the host when enabled turns false', async () => {
    await render({enabled: true})
    const host = await mountedHost()
    await render({enabled: false})
    expect(host.destroyed).toBe(1)
    expect(hosts).toHaveLength(1)
  })

  it('does not re-mount when onLiveChange, navigate or revalidator change identity', async () => {
    const first = vi.fn()
    const second = vi.fn()
    await render({enabled: true, onLiveChange: first})
    const host = await mountedHost()
    await render({enabled: true, onLiveChange: second})
    // Navigation and revalidation give new navigate/revalidator values.
    await act(async () => router.navigate('/about'))
    await act(async () => host.options.refresh!())
    await vi.waitFor(() => expect(loads).toBe(2))
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(hosts).toHaveLength(1)
    expect(host.destroyed).toBe(0)
    // The latest prop is the one called.
    await act(async () => host.options.onLiveChange!(change, liveRefresh(host)))
    expect(second).toHaveBeenCalledWith(change, expect.any(Function))
    expect(first).not.toHaveBeenCalled()
  })

  it('re-mounts when a connection option changes', async () => {
    await render({enabled: true, position: 'bottom'})
    const first = await mountedHost()
    await render({enabled: true, position: 'top'})
    const second = await mountedHost(2)
    expect(first.destroyed).toBe(1)
    expect(second.options.position).toBe('top')
  })
})

describe('<PreviewBarFrame> (react-router/client)', () => {
  beforeEach(() => {
    bar.mounted.length = 0
    bar.unmounted = 0
  })

  it('mounts the bar into its element once, with the loader data, and unmounts it', async () => {
    const data = {brand: {title: 'Acme'}} as never
    await act(async () => root.render(<PreviewBarFrame data={data} />))
    await vi.waitFor(() => expect(bar.mounted).toHaveLength(1))
    expect(bar.mounted[0]!.data).toBe(data)
    expect(bar.mounted[0]!.element.style.height).toBe('100%')
    expect(container.contains(bar.mounted[0]!.element)).toBe(true)
    await act(async () => root.unmount())
    expect(bar.unmounted).toBe(1)
    root = createRoot(container)
  })

  it('remounts when the data changes, never two roots at once', async () => {
    await act(async () => root.render(<PreviewBarFrame data={{v: 1} as never} />))
    await vi.waitFor(() => expect(bar.mounted).toHaveLength(1))
    await act(async () => root.render(<PreviewBarFrame data={{v: 2} as never} />))
    await vi.waitFor(() => expect(bar.mounted).toHaveLength(2))
    expect(bar.unmounted).toBe(1)
  })
})
