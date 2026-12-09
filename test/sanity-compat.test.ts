import {evaluate, parse} from 'groq-js'
import {describe, expect, it} from 'vitest'
import {emulateSanityPruning} from '../src/cloudflare/sanity-compat'

async function run(query: string, dataset: unknown[]) {
  const tree = emulateSanityPruning(parse(query))
  return (await evaluate(tree, {dataset})).get()
}

describe('emulateSanityPruning', () => {
  it('returns null for an object none of whose projected fields exist', async () => {
    const result = await run('*[_id == "page"][0]{seo{title, description}}', [
      {_id: 'page', _type: 'page', seo: {url: '/about'}},
    ])
    expect(result).toEqual({seo: null})
  })

  it('keeps an object that has a _type, as Sanity does', async () => {
    const result = await run('*[_id == "link"][0]{anchor{url, label}}', [
      {_id: 'link', _type: 'link', anchor: {_type: 'anchor'}},
    ])
    expect(result).toEqual({anchor: {url: null, label: null}})
  })

  it('keeps an object when one projected field exists', async () => {
    const result = await run('*[_id == "page"][0]{seo{title, description}}', [
      {_id: 'page', _type: 'page', seo: {title: 'About'}},
    ])
    expect(result).toEqual({seo: {title: 'About', description: null}})
  })
})
