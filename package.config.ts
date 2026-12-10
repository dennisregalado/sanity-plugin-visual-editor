import {defineConfig} from '@sanity/pkg-utils'

const entries = {
  '.': 'core/index',
  './bar': 'bar/index',
  './host': 'host/index',
  './server': 'server/index',
  './sveltekit': 'sveltekit/index',
  './next': 'next/index',
  './next/client': 'next/client',
  './react': 'react/index',
  './react-router': 'react-router/index',
  './react-router/client': 'react-router/client',
  './studio': 'studio/index',
  './cloudflare': 'cloudflare/index',
}

export default defineConfig({
  dist: 'dist',
  tsconfig: 'tsconfig.dist.json',
  exports: Object.fromEntries(
    Object.entries(entries).map(([subpath, source]) => {
      const out = subpath === '.' ? 'index' : subpath.slice(2).replace('/', '-')
      const ext = source.endsWith('/client') || source === 'react/index' ? 'tsx' : 'ts'
      return [
        subpath,
        {source: `./src/${source}.${ext}`, import: `./dist/${out}.js`, default: `./dist/${out}.js`},
      ]
    }),
  ),
  // `next/client`'s server stand-in for the bar, reached only through `imports` (`#next-bar`).
  // `react`'s, reached through `#visual-editor-bar`.
  bundles: [
    {source: './src/next/bar-server.ts', import: './dist/next-bar-server.js'},
    {source: './src/react/bar-server.ts', import: './dist/react-bar-server.js'},
  ],
  // Framework packages stay imports in the output.
  // Kept as bare specifiers: Next swaps `next/headers` and `next/navigation` for route-handler
  // builds only when they're imported by name, not as `next/navigation.js`.
  deps: {
    neverBundle: [
      // Resolved by the app's bundler from `package.json` `imports`, per environment.
      /^#next-bar$/,
      /^#visual-editor-bar$/,
      /^@sveltejs\/kit(\/.*)?$/,
      /^next(\/.*)?$/,
      /^react-router(\/.*)?$/,
      /^sanity(\/.*)?$/,
      /^history$/,
      /^cloudflare:/,
      /^groq-js$/,
    ],
  },
  // No release tags (`@public`/`@beta`) on this API yet.
  tsdoc: false,
})
