// `react`'s `PreviewBarFrame` loads the bar as `#visual-editor-bar`: the bar in the browser, a stub
// in server builds. Workers bundlers (the Cloudflare Vite plugin, wrangler) also match `browser`,
// so the server conditions must come first: resolvers take the first key that matches. (The
// TanStack Start example's Worker size budget in CI checks the result end to end.)
import {describe, expect, test} from 'vitest'

import pkg from '../package.json'
import * as stub from '../src/react/bar-server'

describe('#visual-editor-bar', () => {
  test('resolves to the stub on servers and Workers, and to the bar in the browser', () => {
    const map = pkg.imports['#visual-editor-bar']
    expect(Object.entries(map)).toEqual([
      ['workerd', './dist/react-bar-server.js'],
      ['worker', './dist/react-bar-server.js'],
      ['node', './dist/react-bar-server.js'],
      ['browser', './dist/bar.js'],
      ['default', './dist/react-bar-server.js'],
    ])
  })

  test('the stub has what PreviewBarFrame mounts, and refuses to run', () => {
    expect(Object.keys(stub)).toEqual(['mountPreviewBar'])
    expect(() => stub.mountPreviewBar(null as never, null as never)).toThrow(/browser only/)
  })
})
