/**
 * The one place cookies are read from a web `Request` and written as `Set-Cookie` values, for the
 * framework-neutral handlers and for adapters answering ahead of their framework.
 */

export type CookieOptions = {
  path?: string
  httpOnly?: boolean
  secure?: boolean
  sameSite?: 'lax' | 'strict' | 'none'
  /** Seconds; `0` deletes the cookie. Omitted: a session cookie. */
  maxAge?: number
}

/** A request cookie's decoded value, or `undefined` when it is absent or malformed. */
export function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const index = part.indexOf('=')
    if (index < 0 || part.slice(0, index).trim() !== name) continue
    try {
      return decodeURIComponent(part.slice(index + 1).trim())
    } catch {
      return undefined
    }
  }
  return undefined
}

/** A `Set-Cookie` header value. */
export function serializeCookie(name: string, value: string, options: CookieOptions = {}): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${options.path ?? '/'}`]
  if (options.maxAge !== undefined) parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAge))}`)
  if (options.httpOnly) parts.push('HttpOnly')
  if (options.secure) parts.push('Secure')
  const sameSite = options.sameSite ?? 'lax'
  parts.push(`SameSite=${sameSite.charAt(0).toUpperCase()}${sameSite.slice(1)}`)
  return parts.join('; ')
}

/**
 * The preview cookies' attributes, as `handlePreviewMode` and Next.js's draft mode set theirs:
 * `SameSite=None; Secure` so they also work inside the Studio's frame, `Lax` on plain-HTTP local
 * development.
 */
export function previewCookieOptions(request: Request | URL): CookieOptions {
  const url = request instanceof URL ? request : new URL(request.url)
  const secure = url.protocol === 'https:'
  return {path: '/', httpOnly: true, sameSite: secure ? 'none' : 'lax', secure}
}

/** The byte length of a string as UTF-8, for body size limits. */
export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

/**
 * Whether a state-changing request comes from this site's own pages. The `Origin` header must name
 * the host the request was sent to: the request URL's, or behind a proxy that rewrites it, the
 * `X-Forwarded-Host` or `Host` header's. A page on another site can set none of these.
 */
export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin')
  if (!origin) return false
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    return false
  }
  if (origin === new URL(request.url).origin) return true
  const hosts = [request.headers.get('x-forwarded-host'), request.headers.get('host')]
  return hosts.some((host) => host?.split(',')[0].trim().toLowerCase() === url.host.toLowerCase())
}
