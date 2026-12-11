import {isbot} from 'isbot'
import {renderToReadableStream} from 'react-dom/server'
import {ServerRouter, type EntryContext} from 'react-router'

// React Router's streaming entry for the Workers runtime (Web Streams, not Node's).
export default async function handleRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  routerContext: EntryContext,
) {
  let shellRendered = false
  const body = await renderToReadableStream(
    <ServerRouter context={routerContext} url={request.url} />,
    {
      onError(error: unknown) {
        responseStatusCode = 500
        // Errors before the shell renders reject the promise above instead.
        if (shellRendered) console.error(error)
      },
    },
  )
  shellRendered = true
  // Crawlers get the whole page at once.
  const userAgent = request.headers.get('user-agent')
  if ((userAgent && isbot(userAgent)) || routerContext.isSpaMode) await body.allReady
  responseHeaders.set('content-type', 'text/html')
  return new Response(body, {
    headers: responseHeaders,
    status: responseStatusCode,
  })
}
