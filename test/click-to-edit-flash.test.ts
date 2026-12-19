// @vitest-environment jsdom
import {afterEach, describe, expect, test, vi} from 'vitest'

import {isPreviewBarMessage} from '../src/core/protocol'
import {mountPreviewBarFrame} from '../src/host'
import {mountClickToEdit} from '../src/host/overlay'

afterEach(() => {
  vi.useRealTimers()
  document.body.replaceChildren()
})

/** An editable element drawn at `rect` (jsdom has no layout). */
function editable(path: string, rect: {left: number; top: number; width: number; height: number}) {
  const element = document.createElement('div')
  element.setAttribute('data-sanity', `id=home;type=page;path=${path}`)
  element.getBoundingClientRect = () =>
    ({...rect, right: rect.left + rect.width, bottom: rect.top + rect.height}) as DOMRect
  document.body.appendChild(element)
  return element
}

function flashes() {
  const layer = document.querySelector('sanity-plugin-visual-editor-overlay')
  return layer?.shadowRoot?.querySelectorAll('.flash').length ?? 0
}

describe('the inspector flash', () => {
  test('outlines each editable box on screen once, then clears', () => {
    vi.useFakeTimers()
    editable('title', {left: 10, top: 10, width: 200, height: 40})
    // A wrapper with the same box as its child: one outline.
    editable('heading', {left: 10, top: 60, width: 200, height: 40})
    editable('heading.text', {left: 10, top: 60, width: 200, height: 40})
    // Below the fold.
    editable('footer', {left: 10, top: 5000, width: 200, height: 40})
    const clickToEdit = mountClickToEdit({active: true, onEdit: () => {}})

    clickToEdit.flash()
    expect(flashes()).toBe(2)
    vi.advanceTimersByTime(1200)
    expect(flashes()).toBe(0)
    clickToEdit.destroy()
  })

  test('does nothing while off, and ends on scroll or when turned off', () => {
    editable('title', {left: 10, top: 10, width: 200, height: 40})
    const clickToEdit = mountClickToEdit({active: false, onEdit: () => {}})

    clickToEdit.flash()
    expect(flashes()).toBe(0)

    clickToEdit.setActive(true)
    clickToEdit.flash()
    expect(flashes()).toBe(1)
    window.dispatchEvent(new Event('scroll'))
    expect(flashes()).toBe(0)

    clickToEdit.flash()
    clickToEdit.setActive(false)
    expect(flashes()).toBe(0)
    clickToEdit.destroy()
  })

  test('the framed page flashes only when the inspector message asks', () => {
    editable('title', {left: 10, top: 10, width: 200, height: 40})
    const host = mountPreviewBarFrame({refresh: () => {}, navigate: () => {}})
    const send = (data: unknown) =>
      window.dispatchEvent(
        new MessageEvent('message', {data, origin: window.location.origin, source: window}),
      )

    // Resent after every page load: no flash.
    send({type: 'sanity-visual-editor:inspector', active: true})
    expect(flashes()).toBe(0)
    send({type: 'sanity-visual-editor:inspector', active: false})
    // The editor turned it on.
    send({type: 'sanity-visual-editor:inspector', active: true, flash: true})
    expect(flashes()).toBe(1)
    host.destroy()
  })

  test('`flash` is an optional boolean', () => {
    const inspector = (fields: object) =>
      isPreviewBarMessage({type: 'sanity-visual-editor:inspector', active: true, ...fields})
    expect(inspector({})).toBe(true)
    expect(inspector({flash: true})).toBe(true)
    expect(inspector({flash: false})).toBe(true)
    expect(inspector({flash: 'yes'})).toBe(false)
  })
})
