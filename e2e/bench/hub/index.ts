/**
 * The preview hub as the benchmark runs it: the library's hub from this checkout's source, with
 * its requests to Sanity sent to the local mock (`MOCK_SANITY_HOST`) instead. Nothing else differs
 * from a deployed hub Worker (`export {PreviewHub, default} from '…/cloudflare'`), except the
 * optional simulated latency below.
 */
import {env} from 'cloudflare:workers'

const realFetch = globalThis.fetch

globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
  const href = input instanceof Request ? input.url : String(input)
  const url = new URL(href)
  if (!url.hostname.endsWith('.api.sanity.io')) return realFetch(input, init)
  const mock = new URL((env as {MOCK_SANITY_HOST: string}).MOCK_SANITY_HOST)
  url.protocol = mock.protocol
  url.host = mock.host
  return input instanceof Request ? realFetch(new Request(url, input), init) : realFetch(url, init)
}

import hub from '../../../src/cloudflare/index.ts'

/**
 * `--hub-rtt`: the round trip between the storefront Worker and the hub's Durable Object, added to
 * every read (`/query`, `/queries`). In production the two are often in different locations.
 */
const rtt = () => Number((env as {HUB_RTT_MS?: string}).HUB_RTT_MS ?? 0)
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export default {
  async fetch(request: Request, workerEnv: never, ctx: never) {
    const read = request.method === 'POST' && /\/quer(y|ies)$/.test(new URL(request.url).pathname)
    if (!read || !rtt()) return hub.fetch(request, workerEnv, ctx)
    await sleep(rtt() / 2)
    const response = await hub.fetch(request, workerEnv, ctx)
    await sleep(rtt() / 2)
    return response
  },
}

export {PreviewHub} from '../../../src/cloudflare/index.ts'
