import {readFileSync} from 'node:fs'
import {describe, expect, test} from 'vitest'

import {previewParamToFollow} from '../src/studio/preview-param'

// Sanity 7.1 keeps a tool mounted after the editor leaves it. A second document's location link
// changed `?preview=` but left the kept Visual Editor on the first document's page (2.8.0).
describe('a ?preview= from outside moves the kept tool', () => {
  test('a location link to another page', () => {
    expect(previewParamToFollow('/about-us', '/store-locator', '/store-locator')).toBe('/about-us')
  })

  test('the value the tool wrote itself: stays', () => {
    expect(previewParamToFollow('/store-locator', '/store-locator', '/store-locator')).toBeNull()
  })

  test('the page already showing: stays', () => {
    expect(previewParamToFollow('/about-us', '/store-locator', '/about-us')).toBeNull()
  })

  test('no param (the navbar link): the page the editor left', () => {
    expect(previewParamToFollow(null, '/store-locator', '/store-locator')).toBeNull()
  })

  test('not a path on the site: stays', () => {
    expect(previewParamToFollow('https://evil.example/', '/', '/')).toBeNull()
    expect(previewParamToFollow('//evil.example/', '/', '/')).toBeNull()
  })

  test('before the site connects: goes there once it does', () => {
    expect(previewParamToFollow('/about-us', '/store-locator', null)).toBe('/about-us')
  })

  // The tool can't be rendered here (it needs a running Studio), so this reads its source.
  test('the tool follows the param, not only on mount', () => {
    const source = readFileSync(
      new URL('../src/studio/VisualEditorTool.tsx', import.meta.url),
      'utf8',
    )
    expect(source).toMatch(/previewParamToFollow\(previewParam, syncedPreviewParam\.current/)
    expect(source).toMatch(/\}, \[previewParam, navigatePreview\]\)/)
    expect(source).toMatch(/syncedPreviewParam\.current = pagePath/)
  })
})
