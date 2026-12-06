// `next/client` loads the bar as `#next-bar`: the bar in the browser, a stub in Next's server build,
// so the site's Worker doesn't carry the bar and the Studio behind it. (The Next example's Worker
// size budget in CI checks the result end to end.)
import {describe, expect, test} from 'vitest'

import pkg from '../package.json'
import * as stub from '../src/next/bar-server'

describe('#next-bar', () => {
  test('resolves to the bar in the browser and to the stub elsewhere', () => {
    expect(pkg.imports['#next-bar']).toEqual({
      browser: './dist/bar.js',
      default: './dist/next-bar-server.js',
    })
    expect(pkg.files).toContain('dist')
  })

  test('the stub has what next/client mounts, and refuses to run', () => {
    expect(Object.keys(stub).sort()).toEqual(['mountPreviewBar', 'mountPreviewLinkError'])
    expect(() => stub.mountPreviewBar(null as never, null as never)).toThrow(/browser only/)
    expect(() => stub.mountPreviewLinkError(null as never, null as never)).toThrow(/browser only/)
  })
})
