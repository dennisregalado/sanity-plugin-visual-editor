import {describe, expect, test} from 'vitest'
import {ticketExpires, ticketHub} from '../src/next/live-ticket'

describe('live ticket in the tab', () => {
  test('the hub it names, including release stacks with dots and commas', () => {
    expect(ticketHub('drafts.1767225600.sig')).toBe('drafts')
    expect(ticketHub('rABC,drafts.1767225600.sig')).toBe('rABC,drafts')
    expect(ticketHub('a.b.1767225600.sig')).toBe('a.b')
    expect(ticketHub(undefined)).toBeNull()
    expect(ticketHub('nodots')).toBeNull()
  })

  test('when it expires, in ms', () => {
    expect(ticketExpires('drafts.1767225600.sig')).toBe(1_767_225_600_000)
    expect(ticketExpires('rABC,drafts.1767225600.sig')).toBe(1_767_225_600_000)
    expect(ticketExpires('drafts.soon.sig')).toBeNull()
    expect(ticketExpires('nodots')).toBeNull()
    expect(ticketExpires(undefined)).toBeNull()
  })
})
