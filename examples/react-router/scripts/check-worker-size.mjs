// Fails when the site Worker's upload grows past a budget. Runs at the end of `npm run build`: it
// measures the dry-run bundle in `.wrangler/dry-run` the way `wrangler deploy` reports it (the
// modules gzipped together). Cloudflare's limit is 3 MiB gzipped on the Workers Free plan and
// 10 MiB on paid plans.
//
// The budget sits a little above what the example builds today (about 290 KiB: React DOM's
// server renderer, React Router, `@sanity/client` and the library's server). A jump usually means
// browser-only code reached the server build: `react-router/client` imports the bar as
// `#react-router-bar` so the Worker gets a stub in its place, not the bar and the Sanity Studio
// behind it.
import {readdirSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {gzipSync} from 'node:zlib'

const BUDGET_KIB = 400
const dir = '.wrangler/dry-run'

const modules = readdirSync(dir, {recursive: true, withFileTypes: true})
  .filter((entry) => entry.isFile() && /\.m?js$/.test(entry.name))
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
      '(the bar, Sanity UI, the Studio) in .wrangler/dry-run/assets.',
  )
  process.exit(1)
}
