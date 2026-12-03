// pkg-utils builds the TypeScript entries; the SvelteKit components ship as `.svelte` source for
// the site's own Svelte compiler, so they're copied as they are, next to `dist/bar.js` and
// `dist/host.js`, which they import.
import {cpSync, mkdirSync} from 'node:fs'

mkdirSync('dist/svelte', {recursive: true})
cpSync('src/svelte', 'dist/svelte', {recursive: true})
