// Fails when the site Worker's upload grows past a budget. Run after `npm run build`: it measures
// the Worker's modules in `dist/server` (rebuilt clean by every `vite build`) the way
// `wrangler deploy` reports them (gzipped together). Cloudflare's limit is 3 MiB gzipped on the Workers Free plan.
//
// The budget sits a little above what the example builds today (about 324 KiB gzipped). A jump
// usually means browser-only code reached the server build: if `PreviewBarFrame` resolved the bar
// there (Workers match the `browser` condition), the bar and the Sanity Studio behind it would be
// bundled into the Worker (about 4.2 MiB gzipped).
import {readdirSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {gzipSync} from 'node:zlib'

const BUDGET_KIB = 450
const dir = 'dist/server'

const modules = readdirSync(dir, {recursive: true, withFileTypes: true})
  .filter((entry) => entry.isFile() && /\.(m?js|wasm)$/.test(entry.name))
  .map((entry) => readFileSync(join(entry.parentPath, entry.name)))
if (!modules.length) throw new Error(`No Worker bundle in ${dir}: run \`npm run build\``)

const kib = (bytes) => bytes / 1024
const raw = kib(modules.reduce((sum, module) => sum + module.byteLength, 0))
const gzip = kib(gzipSync(Buffer.concat(modules)).byteLength)
console.log(
  `Worker upload: ${raw.toFixed(2)} KiB / gzip: ${gzip.toFixed(2)} KiB (budget ${BUDGET_KIB} KiB)`,
)
if (gzip > BUDGET_KIB) {
  console.error(
    `The site Worker is over its ${BUDGET_KIB} KiB gzipped budget. Look for browser-only code ` +
      '(`@sanity/ui`, `sanity`) in dist/server.',
  )
  process.exit(1)
}
