import {describe, expect, test} from 'vitest'
import {trackEdit, type Baseline} from '../src/studio/live-edit-changes'

/** Feed form values in order; returns which ones would be sent. */
function sent(values: {_id: string; [field: string]: unknown}[]): boolean[] {
  let last: Baseline | null = null
  return values.map((value) => {
    const edit = trackEdit(last, value)
    last = edit.last
    return edit.send
  })
}

describe('trackEdit', () => {
  test('the first keystroke on a document with no draft is sent', () => {
    expect(
      sent([
        {_id: 'home', _type: 'page', title: 'Home'},
        {_id: 'drafts.home', _type: 'page', title: 'HomeA'},
        {_id: 'drafts.home', _type: 'page', title: 'HomeAB'},
      ]),
    ).toEqual([false, true, true])
  })

  test('opening a draft is not an edit; typing in it is', () => {
    expect(
      sent([
        {_id: 'drafts.home', _type: 'page', title: 'Home'},
        {_id: 'drafts.home', _type: 'page', title: 'HomeA'},
      ]),
    ).toEqual([false, true])
  })

  test('a save that changes only system fields is not an edit', () => {
    expect(
      sent([
        {_id: 'drafts.home', _type: 'page', title: 'Home', _rev: 'a'},
        {_id: 'drafts.home', _type: 'page', title: 'Home', _rev: 'b', _updatedAt: 'now'},
      ]),
    ).toEqual([false, false])
  })

  test('the draft appearing with the same content is not an edit', () => {
    expect(
      sent([
        {_id: 'home', _type: 'page', title: 'Home'},
        {_id: 'drafts.home', _type: 'page', title: 'Home'},
      ]),
    ).toEqual([false, false])
  })

  test('another document in the same input starts over', () => {
    expect(
      sent([
        {_id: 'drafts.home', _type: 'page', title: 'Home'},
        {_id: 'drafts.about', _type: 'page', title: 'About'},
      ]),
    ).toEqual([false, false])
  })

  test('published-only and release versions are not sent', () => {
    expect(
      sent([
        {_id: 'home', _type: 'page', title: 'Home'},
        {_id: 'home', _type: 'page', title: 'Home 2'},
      ]),
    ).toEqual([false, false])
    expect(
      sent([
        {_id: 'versions.r1.home', _type: 'page', title: 'Home'},
        {_id: 'versions.r1.home', _type: 'page', title: 'Home 2'},
      ]),
    ).toEqual([false, false])
  })
})
