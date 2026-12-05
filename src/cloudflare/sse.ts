export interface SseEvent {
  id?: string
  event: string
  data: string
}

/**
 * Parse a `text/event-stream` body into events. Comments and `retry:` lines are skipped, but every
 * chunk read calls `onActivity`: a keepalive comment yields no event, yet shows the stream is
 * alive (see the stall watchdog in the preview hub).
 */
export async function* parseSse(
  body: ReadableStream<Uint8Array>,
  onActivity?: () => void,
): AsyncGenerator<SseEvent> {
  const reader = body
    .pipeThrough(new TextDecoderStream() as unknown as ReadableWritablePair<string, Uint8Array>)
    .getReader()
  let buffer = ''

  try {
    while (true) {
      const {done, value} = await reader.read()
      if (done) return
      onActivity?.()
      buffer += value.replace(/\r\n?/g, '\n')

      let boundary: number
      while ((boundary = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        const event = parseBlock(block)
        if (event) yield event
      }
    }
  } finally {
    reader.releaseLock()
  }
}

function parseBlock(block: string): SseEvent | null {
  let id: string | undefined
  let event = 'message'
  const data: string[] = []

  for (const line of block.split('\n')) {
    if (!line || line.startsWith(':')) continue
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '')
    if (field === 'id') id = value
    else if (field === 'event') event = value
    else if (field === 'data') data.push(value)
  }

  if (!data.length && !id && event === 'message') return null
  return {id, event, data: data.join('\n')}
}
