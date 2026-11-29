import {describe, expect, it} from 'vitest'
import {
  createSanityAttr,
  encodeSanityNode,
  parseSanityNode,
  sanityAttr,
} from '../src/core/sanity-node'

describe('encodeSanityNode / sanityAttr / createSanityAttr', () => {
  it('encodes a SanityNode and round-trips through parseSanityNode', () => {
    const encoded = encodeSanityNode({
      id: 'drafts.page-home',
      type: 'page',
      path: 'sections:k1.heading',
      base: '/studio',
      workspace: 'default',
    })
    expect(encoded).toBe(
      'id=page-home;type=page;path=sections%3Ak1.heading;base=%2Fstudio;workspace=default',
    )
    expect(parseSanityNode(encoded)).toEqual({
      id: 'page-home',
      type: 'page',
      path: 'sections:k1.heading',
      base: '/studio',
      workspace: 'default',
    })
  })

  it('builds a data-sanity attribute from Sanity {_id, _type} or {id, type} and structured paths', () => {
    const fromDoc = sanityAttr({_id: 'versions.spring.page-about', _type: 'page'}, [
      'sections',
      {_key: 's1'},
      'heading',
    ])
    expect(parseSanityNode(fromDoc['data-sanity'])).toEqual({
      id: 'page-about',
      type: 'page',
      path: 'sections:s1.heading',
    })

    const fromSimple = sanityAttr({id: 'header', type: 'header'}, 'links:0.label')
    expect(parseSanityNode(fromSimple['data-sanity'])).toEqual({
      id: 'header',
      type: 'header',
      path: 'links:0.label',
    })
  })

  it('returns an empty object when disabled or given incomplete inputs', () => {
    expect(sanityAttr({_id: 'page-home', _type: 'page'}, 'heading', {enabled: false})).toEqual({})
    expect(sanityAttr(null, 'heading')).toEqual({})
    expect(sanityAttr({_id: '', _type: 'page'}, 'heading')).toEqual({})
    expect(sanityAttr({_id: 'page-home', _type: 'page'}, '')).toEqual({})
    expect(sanityAttr({_id: 'page-home', _type: 'page'}, [])).toEqual({})
  })

  it('creates a scoped builder via createSanityAttr', () => {
    const attr = createSanityAttr({_id: 'page-home', _type: 'page'}, {enabled: true})
    expect(parseSanityNode(attr('title')['data-sanity'])).toEqual({
      id: 'page-home',
      type: 'page',
      path: 'title',
    })
    const off = createSanityAttr({_id: 'page-home', _type: 'page'}, {enabled: false})
    expect(off('title')).toEqual({})
  })
})
