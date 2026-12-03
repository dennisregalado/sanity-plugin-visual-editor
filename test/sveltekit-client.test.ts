// @vitest-environment jsdom
import {flushSync, mount, unmount} from 'svelte'
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest'

import {goto, refreshAll} from '$app/navigation'
import {page} from '$app/state'

const hosts = vi.hoisted(() => ({
  connect: vi.fn(),
  mountBar: vi.fn(),
}))

vi.mock('../src/host', () => ({connectVisualEditor: hosts.connect}))
vi.mock('../src/bar', () => ({mountPreviewBar: hosts.mountBar}))

import {PreviewBarFrame, VisualEditor} from '../src/svelte/index.js'

type Host = {setPath: ReturnType<typeof vi.fn>; setLiveStatus: () => void; destroy: () => void}
let made: Host[]
let mounted: Record<string, unknown>[] = []

/** Lets the component's dynamic import resolve, then flushes effects. */
async function settle() {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
  flushSync()
}

function render(component: unknown, props: Record<string, unknown> = {}) {
  const component_ = mount(component as never, {target: document.body, props})
  mounted.push(component_)
  return component_
}

beforeEach(() => {
  made = []
  hosts.connect.mockReset().mockImplementation(() => {
    const host = {setPath: vi.fn(), setLiveStatus: () => {}, destroy: vi.fn()}
    made.push(host)
    return host
  })
  hosts.mountBar.mockReset().mockImplementation(() => vi.fn())
  vi.mocked(goto).mockClear()
  vi.mocked(refreshAll).mockClear()
  page.data = {}
  page.url = new URL('https://shop.example/')
})

afterEach(() => {
  for (const component of mounted) unmount(component)
  mounted = []
})

describe('<VisualEditor /> (SvelteKit)', () => {
  test('reads page.data.visualEditor with no props', async () => {
    page.data = {visualEditor: {enabled: true, basePath: '/__bar', direct: true}}
    render(VisualEditor)
    await settle()
    expect(hosts.connect).toHaveBeenCalledTimes(1)
    expect(hosts.connect.mock.calls[0]![0]).toMatchObject({
      enabled: true,
      basePath: '/__bar',
      direct: true,
    })
    expect(made[0]!.setPath).toHaveBeenLastCalledWith('/')
  })

  test('does nothing outside preview', async () => {
    page.data = {visualEditor: {enabled: false}}
    render(VisualEditor)
    await settle()
    render(VisualEditor, {enabled: false})
    await settle()
    expect(hosts.connect).not.toHaveBeenCalled()
  })

  test('props override the server data', async () => {
    page.data = {visualEditor: {enabled: true, direct: true}}
    render(VisualEditor, {direct: false, position: 'top', live: false})
    await settle()
    expect(hosts.connect.mock.calls[0]![0]).toMatchObject({
      direct: false,
      position: 'top',
      live: false,
    })
  })

  test('refreshes with refreshAll, navigates with goto, and follows client navigation', async () => {
    page.data = {visualEditor: {enabled: true}}
    render(VisualEditor)
    await settle()
    const options = hosts.connect.mock.calls[0]![0]
    await options.refresh()
    expect(refreshAll).toHaveBeenCalledTimes(1)
    options.onLiveChange({})
    expect(refreshAll).toHaveBeenCalledTimes(2)
    options.navigate('/pages/a')
    expect(goto).toHaveBeenCalledWith('/pages/a')

    page.url = new URL('https://shop.example/pages/a?x=1')
    flushSync()
    expect(made[0]!.setPath).toHaveBeenLastCalledWith('/pages/a?x=1')
  })

  test('a navigation that keeps the same settings does not re-mount the bar', async () => {
    page.data = {visualEditor: {enabled: true, basePath: '/__bar'}}
    render(VisualEditor)
    await settle()
    page.data = {visualEditor: {enabled: true, basePath: '/__bar'}, product: 'hat'}
    page.url = new URL('https://shop.example/products/hat')
    await settle()
    expect(hosts.connect).toHaveBeenCalledTimes(1)
    expect(made[0]!.destroy).not.toHaveBeenCalled()
  })

  test('leaving preview tears the bar down; onLiveChange replaces the refresh', async () => {
    const onLiveChange = vi.fn()
    page.data = {visualEditor: {enabled: true}}
    render(VisualEditor, {onLiveChange})
    await settle()
    hosts.connect.mock.calls[0]![0].onLiveChange({id: 'x'})
    expect(onLiveChange).toHaveBeenCalledWith({id: 'x'})
    expect(refreshAll).not.toHaveBeenCalled()

    page.data = {visualEditor: {enabled: false}}
    await settle()
    expect(made[0]!.destroy).toHaveBeenCalledTimes(1)
  })

  test('unmounting before the host loads mounts nothing', async () => {
    page.data = {visualEditor: {enabled: true}}
    const component = render(VisualEditor)
    unmount(component)
    mounted = []
    await settle()
    expect(hosts.connect).not.toHaveBeenCalled()
  })
})

describe('<PreviewBarFrame /> (SvelteKit)', () => {
  test('mounts the bar with the page data, or the data and options it is given', async () => {
    const data = {brand: {title: 'Acme'}}
    page.data = data
    render(PreviewBarFrame)
    await settle()
    const [element, barData, options] = hosts.mountBar.mock.calls[0]!
    expect(element).toBeInstanceOf(HTMLDivElement)
    expect(barData).toBe(data)
    expect(options).toBeUndefined()

    unmount(mounted.pop()!)
    expect(hosts.mountBar.mock.results[0]!.value).toHaveBeenCalledTimes(1)
    const given = {brand: {title: 'Other'}}
    const opts = {visualEditor: false}
    render(PreviewBarFrame, {data: given, options: opts})
    await settle()
    expect(hosts.mountBar.mock.calls[1]!.slice(1)).toEqual([given, opts])
  })
})
