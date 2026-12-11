/**
 * The preview hub as the benchmark runs it: the library's hub from this checkout's source, with
 * its requests to Sanity sent to the local mock (`MOCK_SANITY_HOST`) instead. Nothing else differs
 * from a deployed hub Worker (`export {PreviewHub, default} from '…/cloudflare'`).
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

export {PreviewHub, default} from '../../../src/cloudflare/index.ts'
