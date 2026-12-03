/**
 * Credentials for reaching the realtime preview hub over the public internet, for sites that
 * aren't on Cloudflare and so can't use a service binding. Shared by the site's server
 * (`remotePreviewHub`) and the hub worker (`sanity-plugin-visual-editor/cloudflare`), which both
 * hold `PREVIEW_HUB_SECRET`.
 *
 * - Server → hub: every request carries `x-preview-hub-auth: <expires>.<signature>`, an HMAC over
 *   the method, path and query, perspective, live-edit flag and a SHA-256 of the body. It is
 *   valid for {@link HUB_REQUEST_TTL_S}.
 * - Browser → hub: a WebSocket can't carry headers, so the site mints a token for one
 *   perspective (`?token=`), valid for {@link HUB_TOKEN_TTL_S}. The hub reads the perspective
 *   and live-edit flag from the token, never from the browser. A token is only checked when a
 *   socket opens or a poll starts: an open socket outlives it.
 */

export const HUB_AUTH_HEADER = 'x-preview-hub-auth'
/** Must match `PERSPECTIVE_HEADER` in the hub worker. */
export const HUB_PERSPECTIVE_HEADER = 'x-preview-perspective'
/** Must match `LIVE_EDIT_HEADER` in the hub worker. */
export const HUB_LIVE_EDIT_HEADER = 'x-live-edit'
/** A signed server request is accepted for this long (clock skew included). */
export const HUB_REQUEST_TTL_S = 60
/** A browser token opens sockets and polls for this long; the browser asks for a new one after. */
export const HUB_TOKEN_TTL_S = 10 * 60
/** The browser may ask the hub to answer an idle long poll sooner than this (default 25 s). */
export const HUB_POLL_TIMEOUT_MIN_MS = 5_000

const encoder = new TextEncoder()

function base64url(bytes: ArrayBuffer | Uint8Array): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

function fromBase64url(value: string): string | null {
  try {
    return atob(value.replace(/-/g, '+').replace(/_/g, '/'))
  } catch {
    return null
  }
}

async function hmac(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    {name: 'HMAC', hash: 'SHA-256'},
    false,
    ['sign'],
  )
  return base64url(await crypto.subtle.sign('HMAC', key, encoder.encode(message)))
}

function equal(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

export async function sha256(body: string): Promise<string> {
  return base64url(await crypto.subtle.digest('SHA-256', encoder.encode(body)))
}

/** What a server request signature covers. */
export type HubRequestClaims = {
  method: string
  /** Path and query, e.g. `/events?after=x`. */
  path: string
  perspective: string
  liveEdit: boolean
  /** {@link sha256} of the body; of the empty string when there is none. */
  bodyHash: string
}

function requestMessage(expires: number, claims: HubRequestClaims) {
  return [
    'hub-request',
    expires,
    claims.method.toUpperCase(),
    claims.path,
    claims.perspective,
    claims.liveEdit ? 1 : 0,
    claims.bodyHash,
  ].join('\n')
}

export async function signHubRequest(
  secret: string,
  claims: HubRequestClaims,
  now = Date.now(),
): Promise<string> {
  const expires = Math.floor(now / 1000) + HUB_REQUEST_TTL_S
  return `${expires}.${await hmac(secret, requestMessage(expires, claims))}`
}

export async function verifyHubRequest(
  secret: string,
  value: string | null,
  claims: HubRequestClaims,
  now = Date.now(),
): Promise<boolean> {
  if (!value) return false
  const [raw, signature] = value.split('.')
  const expires = Number(raw)
  const seconds = now / 1000
  // Not expired, and not minted further ahead than a fresh signature would be (+ skew).
  if (!Number.isInteger(expires) || !signature) return false
  if (expires < seconds || expires > seconds + HUB_REQUEST_TTL_S * 2) return false
  return equal(await hmac(secret, requestMessage(expires, claims)), signature)
}

/** What a browser token grants: one perspective, and whether its socket may send live edits. */
export type HubTokenClaims = {perspective: string; liveEdit: boolean}

function tokenMessage(expires: number, flags: string, perspective: string) {
  return ['hub-token', expires, flags, perspective].join('\n')
}

/** `<expires>.<flags>.<perspective, base64url>.<signature>` */
export async function createHubToken(
  secret: string,
  claims: HubTokenClaims,
  now = Date.now(),
): Promise<{token: string; expiresAt: number}> {
  const expires = Math.floor(now / 1000) + HUB_TOKEN_TTL_S
  const flags = claims.liveEdit ? 'e' : '-'
  const signature = await hmac(secret, tokenMessage(expires, flags, claims.perspective))
  return {
    token: `${expires}.${flags}.${base64url(encoder.encode(claims.perspective))}.${signature}`,
    expiresAt: expires * 1000,
  }
}

/** The token's claims, or `null` for a malformed, forged or expired token. */
export async function verifyHubToken(
  secret: string,
  token: string | null,
  now = Date.now(),
): Promise<HubTokenClaims | null> {
  if (!token) return null
  const [raw, flags, encoded, signature] = token.split('.')
  const expires = Number(raw)
  const seconds = now / 1000
  if (!Number.isInteger(expires) || !signature || (flags !== 'e' && flags !== '-')) return null
  if (expires < seconds || expires > seconds + HUB_TOKEN_TTL_S + 60) return null
  const perspective = fromBase64url(encoded ?? '')
  if (!perspective) return null
  if (!equal(await hmac(secret, tokenMessage(expires, flags, perspective)), signature)) return null
  return {perspective, liveEdit: flags === 'e'}
}

/**
 * What the site's socket route answers a plain `GET` (`accept: application/json`) with when its
 * hub is remote: URLs the browser opens directly, each carrying a token. A site whose hub is a
 * service binding answers `426` instead, and the browser opens the same-origin socket.
 */
export type HubConnectInfo = {
  /** `wss://…/socket?token=…` */
  socket: string
  /** `https://…/events?token=…` (absent for a live-edit connection) */
  events?: string
  /** When the token stops opening connections (ms since the epoch). */
  expiresAt: number
}
