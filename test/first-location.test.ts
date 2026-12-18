import {describe, expect, test, vi} from 'vitest'

// Importing `sanity` can take several seconds on a cold or busy machine.
const load = () => import('../src/studio/locations')

const schemaType = {name: 'page', jsonType: 'object', fields: []} as never
const stores = {documentStore: {} as never, previewStore: {} as never, perspectiveStack: []}
const locations = [
  {title: 'French', href: '/fr'},
  {title: 'Archive', href: '/archive/fr'},
]

/** An observable that emits `values` in turn, and records its unsubscribe. */
function emitting<T>(values: T[]) {
  const unsubscribe = vi.fn()
  return {
    unsubscribe,
    subscribe(next: (value: T) => void) {
      for (const value of values) next(value)
      return {unsubscribe}
    },
  }
}

describe('firstDocumentLocation', () => {
  test('the first page from a per-type state', async () => {
    const {firstDocumentLocation} = await load()
    const location = await firstDocumentLocation({
      id: 'page-fr',
      version: undefined,
      schemaType,
      resolvers: {page: {locations}},
      ...stores,
    })
    expect(location).toEqual(locations[0])
  }, 60_000)

  test('a function resolver’s first state, given the document; then unsubscribes', async () => {
    const {firstDocumentLocation} = await load()
    const source = emitting([{locations}, {locations: []}])
    const resolver = vi.fn(() => source)
    const location = await firstDocumentLocation({
      id: 'page-fr',
      version: undefined,
      schemaType,
      resolvers: resolver as never,
      ...stores,
    })
    expect(location).toEqual(locations[0])
    expect(resolver).toHaveBeenCalledWith(
      expect.objectContaining({id: 'page-fr', type: 'page'}),
      expect.anything(),
    )
    await Promise.resolve()
    expect(source.unsubscribe).toHaveBeenCalled()
  }, 60_000)

  test('null without a resolver for the type, or without locations', async () => {
    const {firstDocumentLocation} = await load()
    const base = {id: 'page-fr', version: undefined, schemaType, ...stores}
    expect(await firstDocumentLocation({...base, resolvers: {author: {locations}}})).toBeNull()
    expect(
      await firstDocumentLocation({...base, resolvers: {page: {message: 'Not on any page'}}}),
    ).toBeNull()
  }, 60_000)
})
