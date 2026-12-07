// Fails when the site Worker's upload grows past a budget. Run after `npm run build:worker`: it
// measures the dry-run bundle in `.wrangler/dry-run` the way `wrangler deploy` reports it (the
// modules gzipped together). Cloudflare's limit is 3 MiB gzipped on the Workers Free plan and
// 10 MiB on paid plans.
//
// The budget sits a little above what the example builds today (about 1.25 MiB, nearly all of
// it Next's own server runtime). A jump usually means browser-only code reached Next's server
// build: before `next/client` kept the preview bar out of it, the bar and the Sanity Studio
// behind it were bundled into the Worker (4.3 MiB gzipped).
import {readdirSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {gzipSync} from 'node:zlib'

const BUDGET_KIB = 1400
const dir = '.wrangler/dry-run'

const modules = readdirSync(dir)
  .filter((file) => !file.endsWith('.map') && file !== 'README.md')
  .map((file) => readFileSync(join(dir, file)))
if (!modules.length) throw new Error(`No Worker bundle in ${dir}: run \`npm run build:worker\``)

const kib = (bytes) => bytes / 1024
const raw = kib(modules.reduce((sum, module) => sum + module.byteLength, 0))
const gzip = kib(gzipSync(Buffer.concat(modules)).byteLength)
console.log(
  `Worker upload: ${raw.toFixed(2)} KiB / gzip: ${gzip.toFixed(2)} KiB (budget ${BUDGET_KIB} KiB)`,
)
if (gzip > BUDGET_KIB) {
  console.error(
    `The site Worker is over its ${BUDGET_KIB} KiB gzipped budget. Look for browser-only code ` +
      'in the server output (.open-next/server-functions/default/handler.mjs.meta.json lists ' +
      'its inputs by size).',
  )
  process.exit(1)
}
