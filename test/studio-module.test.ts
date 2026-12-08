import {describe, expect, test} from 'vitest'
import {loadStudioModule, STUDIO_MODULE_SOURCES} from '../src/bar/load-studio-module'

// Importing `sanity` can take several seconds on a cold or busy machine.
describe('studio module', () => {
  test("the site bar's loader picks the same names as the tool's static module", async () => {
    const {studioModule} = await import('../src/bar/studio-module')
    const loaded = await loadStudioModule()
    expect(Object.keys(loaded).sort()).toEqual(Object.keys(studioModule).sort())
    for (const [name, value] of Object.entries(studioModule)) {
      expect(value, name).toBeDefined()
      expect(loaded[name as keyof typeof loaded], name).toBe(value)
    }
    expect(Object.values(STUDIO_MODULE_SOURCES).flat()).toHaveLength(
      Object.keys(studioModule).length,
    )
  }, 60_000)
})
