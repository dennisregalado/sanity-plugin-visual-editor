/**
 * Signed, expiring link-session cookies: what a `/p/<code>` link leaves in the browser instead of
 * the site's preview secret. The value is `<expires>.<signature>`, where `expires` is in seconds
 * since the epoch and the signature is HMAC-SHA-256 over it, keyed with the preview secret. It
 * proves "opened a live share link, valid until `expires`" and nothing else, so copying it gains
 * no more than the link itself gave.
 */

/** The link-session cookie's default name. */
export const LINK_SESSION_COOKIE = '__sanity_preview_link'

const encoder = new TextEncoder()
const LABEL = 'sanity-preview-bar/link-session/v1:'

function key(secret: string) {
  if (!secret) throw new Error('sanity-visual-editor: the preview secret is empty')
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    {name: 'HMAC', hash: 'SHA-256'},
    false,
    ['sign', 'verify'],
  )
}

function toBase64Url(bytes: ArrayBuffer) {
  let binary = ''
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(value: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null
  try {
    const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'))
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return bytes
  } catch {
    return null
  }
}

/** A link-session cookie value valid until `expiresAt` (ms since the epoch). */
export function signLinkSession(secret: string, expiresAt: number) {
  return sign(LABEL, secret, expiresAt)
}

async function sign(label: string, secret: string, expiresAt: number) {
  const expires = String(Math.floor(expiresAt / 1000))
  const signature = await crypto.subtle.sign(
    'HMAC',
    await key(secret),
    encoder.encode(label + expires),
  )
  return `${expires}.${toBase64Url(signature)}`
}

/**
 * When a link-session cookie value expires (ms since the epoch), or `null` when it is malformed,
 * forged or expired. The signature check is `crypto.subtle.verify`'s, which is constant-time.
 */
export function verifyLinkSession(
  secret: string,
  value: string | undefined | null,
  now = Date.now(),
): Promise<number | null> {
  return verify(LABEL, secret, value, now)
}

async function verify(
  label: string,
  secret: string,
  value: string | undefined | null,
  now: number,
): Promise<number | null> {
  if (!value || value.length > 128) return null
  const match = /^(\d{1,12})\.([A-Za-z0-9_-]+)$/.exec(value)
  if (!match) return null
  const expiresAt = Number(match[1]) * 1000
  if (!(expiresAt > now)) return null
  const signature = fromBase64Url(match[2])
  if (!signature) return null
  const valid = await crypto.subtle.verify(
    'HMAC',
    await key(secret),
    signature,
    encoder.encode(label + match[1]),
  )
  return valid ? expiresAt : null
}

/**
 * Preview-session cookies, for adapters that turn preview mode on themselves (React Router,
 * Hydrogen) rather than through a framework's own draft mode. Same format as a link session, but
 * signed under another label: neither can stand in for the other, so a link's recipient can't
 * turn a link session into an editor's session.
 */
const PREVIEW_LABEL = 'sanity-preview-bar/preview-session/v1:'

/** The preview-session cookie's default name. */
export const PREVIEW_SESSION_COOKIE = '__sanity_preview'

export function signPreviewSession(secret: string, expiresAt: number) {
  return sign(PREVIEW_LABEL, secret, expiresAt)
}

export function verifyPreviewSession(
  secret: string,
  value: string | undefined | null,
  now = Date.now(),
): Promise<number | null> {
  return verify(PREVIEW_LABEL, secret, value, now)
}
