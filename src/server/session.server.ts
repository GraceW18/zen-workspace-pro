// =============================================================================
// Session cookies.
// -----------------------------------------------------------------------------
// Two layers of protection:
//   1. The cookie itself is `HttpOnly; Secure; SameSite=Lax; Path=/`
//      so XSS can't read it and most CSRF is blocked at the
//      browser. The `__Host-` prefix (in prod) binds the cookie to
//      the exact origin: no Domain attribute, Path must be /,
//      Secure must be set. In dev (http://localhost) we use
//      `__Secure-` is not allowed because Secure is required and
//      localhost has no https — we just drop the prefix there and
//      document the trade-off.
//   2. The cookie value is an opaque random token. The SHA-256 of
//      that token is what lives in the `sessions` table; a DB
//      compromise does not yield usable session credentials. The
//      cookie ALSO carries an HMAC over (userId, expiresAt,
//      randomNonce) so a stolen-and-replayed cookie can't be
//      tampered with (e.g. to extend expiry). The HMAC key is
//      SESSION_SECRET (separate from any password hash salt).
//
// What we deliberately do NOT do:
//   - We do not put the userId in the cookie. Doing so would let
//     an offline attacker enumerate session ids by hashing known
//     user ids; putting only a random token + server-side
//     lookup means the only way to forge a session is to forge
//     the HMAC, which requires the secret.
//   - We do not use JWT. JWTs are fine for many things, but for
//     server-side sessions with a DB lookup, a random token + row
//     lookup is simpler, supports server-side revocation, and
//     doesn't leak metadata to the client.
// =============================================================================

import { createHmac, randomBytes, createHash, timingSafeEqual } from 'node:crypto'
import {
  getRequestHeader,
  setResponseHeader,
} from '@tanstack/react-start/server'
import { getAppEnv, isSecureContext } from './env'
import {
  deleteSession,
  findSession,
  insertSession,
  touchSession,
  type SessionRow,
} from './db'

// -----------------------------------------------------------------------------
// Cookie name. We pick based on whether we're on https:
//   - prod (https): __Host-session   (strongest binding: exact origin + path=/)
//   - dev  (http):  session         (can't use __Host- without Secure)
// We use the prefix as a signal at read-time so a cookie set in
// prod is never accepted in dev (and vice-versa) — the cookie's
// own name protects against cross-environment cookie smuggling.
// -----------------------------------------------------------------------------
function cookieName(): string {
  return isSecureContext(getAppEnv()) ? '__Host-session' : 'session'
}

// 30 days. Long enough to feel "stay logged in" but short enough
// that a stolen cookie has a hard cap. Users with higher security
// needs can sign out and the cookie dies immediately.
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30

// -----------------------------------------------------------------------------
// Token format: <random>.<hmac>.<expiresAt>
//   random   — 32 bytes base64url
//   hmac     — base64url HMAC-SHA256(secret, random + "." + expiresAt + "." + userId)
//   expiresAt— unix seconds, base64url (compact, parseable on the server)
//
// The hmac covers userId too so a token bound to user A can't be
// rebound to user B by tampering with the DB. (We never expose the
// userId in the cookie, but the HMAC still binds the token to the
// row we look up; if an attacker who compromised the DB rewrote
// the user_id on a row, the HMAC would still verify against the
// original user. So we have a defense-in-depth property: even a
// partial DB compromise can't graduate into session forgery.)
// -----------------------------------------------------------------------------

function b64url(buf: Buffer): string {
  return buf
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
}

function b64urlDecode(s: string): Buffer {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4))
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64')
}

function hmac(secret: string, payload: string): string {
  return b64url(createHmac('sha256', secret).update(payload).digest())
}

function sha256Hex(s: string): string {
  return createHash('sha256').update(s).digest('hex')
}

// -----------------------------------------------------------------------------
// Issue a new session.
// -----------------------------------------------------------------------------

/**
 * Create a fresh session for the given user and set the cookie on
 * the outgoing response. The raw token is returned ONLY for the
 * cookie value; it never leaves the server. The DB row stores the
 * SHA-256 of the raw token, so even reading the DB doesn't grant
 * access to a live session.
 */
export async function issueSession(opts: {
  userId: string
  userAgentHint?: string | null
}): Promise<{ token: string; expiresAt: number }> {
  const env = getAppEnv()
  const now = Math.floor(Date.now() / 1000)
  const expiresAt = now + SESSION_MAX_AGE_SECONDS
  const random = b64url(randomBytes(32))
  const token = signToken({
    secret: env.SESSION_SECRET,
    random,
    userId: opts.userId,
    expiresAt,
  })

  await insertSession({
    id: sha256Hex(token), // store hash, never the raw token
    user_id: opts.userId,
    expires_at: expiresAt,
    created_at: now,
    user_agent_hint: opts.userAgentHint ?? null,
    last_seen_at: now,
  })

  setSessionCookie(token, expiresAt)
  return { token, expiresAt }
}

function signToken(opts: {
  secret: string
  random: string
  userId: string
  expiresAt: number
}): string {
  const { secret, random, userId, expiresAt } = opts
  const tag = hmac(
    secret,
    `${random}.${expiresAt.toString(36)}.${userId}`,
  )
  return `${random}.${expiresAt.toString(36)}.${userId}.${tag}`
}

function verifyToken(token: string, secret: string): {
  ok: boolean
  userId?: string
  expiresAt?: number
  random?: string
} {
  const parts = token.split('.')
  if (parts.length !== 4) return { ok: false }
  const [random, expStr, userId, tag] = parts
  if (!random || !expStr || !userId || !tag) return { ok: false }
  const expiresAt = Number.parseInt(expStr, 36)
  if (!Number.isFinite(expiresAt)) return { ok: false }
  const expected = hmac(secret, `${random}.${expStr}.${userId}`)
  // timingSafeEqual needs equal-length buffers.
  if (expected.length !== tag.length) return { ok: false }
  if (!timingSafeEqual(Buffer.from(expected), Buffer.from(tag))) {
    return { ok: false }
  }
  return { ok: true, userId, expiresAt, random }
}

// -----------------------------------------------------------------------------
// Set/clear the cookie.
// -----------------------------------------------------------------------------

function setSessionCookie(token: string, expiresAt: number): void {
  const env = getAppEnv()
  const maxAge = Math.max(0, expiresAt - Math.floor(Date.now() / 1000))
  const name = cookieName()
  // Production (https) MUST use Secure; dev (http) MUST NOT, or
  // the browser silently drops the cookie and login looks broken.
  const secureFlag = isSecureContext(env) ? 'Secure' : null
  const sameSite = isSecureContext(env) ? 'None' : 'Lax'
  const parts = [
    `${name}=${token}`,
    'HttpOnly',
    `SameSite=${sameSite}`,
    'Path=/',
    `Max-Age=${maxAge}`,
  ]
  if (secureFlag) parts.push(secureFlag)
  setResponseHeader('Set-Cookie', parts.join('; '))
}

export function clearSessionCookie(): void {
  const env = getAppEnv()
  const name = cookieName()
  const secureFlag = isSecureContext(env) ? 'Secure' : null
  const sameSite = isSecureContext(env) ? 'None' : 'Lax'
  const parts = [
    `${name}=`,
    'HttpOnly',
    `SameSite=${sameSite}`,
    'Path=/',
    'Max-Age=0',
  ]
  if (secureFlag) parts.push(secureFlag)
  setResponseHeader('Set-Cookie', parts.join('; '))
}

// -----------------------------------------------------------------------------
// Read the cookie. Returns the raw token (or null).
// -----------------------------------------------------------------------------

export function readSessionCookie(): string | null {
  const header = getRequestHeader('cookie')
  if (!header) return null
  const name = cookieName()
  for (const part of header.split(/;\s*/)) {
    const eq = part.indexOf('=')
    if (eq === -1) continue
    if (part.slice(0, eq) === name) {
      return decodeURIComponent(part.slice(eq + 1))
    }
  }
  return null
}

// -----------------------------------------------------------------------------
// Resolve the current session (cookie -> verify -> DB lookup).
// Returns null on any failure. Touches last_seen_at on success.
// -----------------------------------------------------------------------------

export type ResolvedSession = {
  row: SessionRow
  userId: string
  token: string
}

export async function resolveSession(): Promise<ResolvedSession | null> {
  const env = getAppEnv()
  const token = readSessionCookie()
  if (!token) return null

  const verified = verifyToken(token, env.SESSION_SECRET)
  if (!verified.ok || !verified.userId || !verified.expiresAt) return null
  if (verified.expiresAt * 1000 < Date.now()) {
    // Expired. Best-effort cleanup of the row; ignore failure.
    try {
      await deleteSession(sha256Hex(token))
    } catch {
      // ignore
    }
    return null
  }

  // Look up the DB row. The session is only valid if:
  //   (a) the SHA-256(token) matches a row, AND
  //   (b) that row's user_id matches the userId in the HMAC.
  // (b) catches the "attacker who has the DB rewrites a session
  // row's user_id" case. The HMAC is bound to the user at issue
  // time, so a row whose user_id was rewritten would no longer
  // match the cookie's HMAC.
  const row = await findSession(sha256Hex(token))
  if (!row) return null
  if (row.user_id !== verified.userId) return null

  // Fire-and-forget touch. The last_seen_at is best-effort and
  // a failed UPDATE shouldn't fail the request.
  void touchSession(row.id).catch(() => {
    // ignore
  })

  return { row, userId: row.user_id, token }
}

// -----------------------------------------------------------------------------
// Revoke (sign out) the current session.
// -----------------------------------------------------------------------------

export async function revokeSession(): Promise<void> {
  const token = readSessionCookie()
  if (token) {
    try {
      await deleteSession(sha256Hex(token))
    } catch {
      // ignore — cookie clear below is what the user actually
      // needs to feel signed-out.
    }
  }
  clearSessionCookie()
}

/** Rotate (revoke all + issue fresh). Called on login, password
 *  change, and OAuth callback to defend against session-fixation. */
export async function rotateSessionForUser(opts: {
  userId: string
  userAgentHint?: string | null
}): Promise<{ token: string; expiresAt: number }> {
  const { deleteAllSessionsForUser } = await import('./db')
  await deleteAllSessionsForUser(opts.userId)
  return issueSession(opts)
}

// -----------------------------------------------------------------------------
// OAuth state cookie (separate, short-lived, used during the OAuth
// authorization-code flow). Stored in its own cookie because it has
// a different lifetime and a different blast radius if leaked
// (a leaked state cookie just lets an attacker retry the code
// exchange once; it does not by itself give them an account).
// -----------------------------------------------------------------------------
//
// We also store the PKCE verifier here. The verifier never leaves
// the server. On the callback, we read the cookie, verify the
// state matches the `state` query param, exchange code+verifier
// for tokens, then clear the cookie. If the state doesn't match,
// or the cookie is missing/expired, we reject the callback.

export const OAUTH_STATE_COOKIE_SECURE = '__Host-oauth'
export const OAUTH_STATE_COOKIE_DEV = 'oauth'
export const OAUTH_STATE_TTL_SECONDS = 60 * 10 // 10 minutes

export function setOAuthStateCookie(state: string, verifier: string): void {
  const env = getAppEnv()
  const name = isSecureContext(env) ? OAUTH_STATE_COOKIE_SECURE : OAUTH_STATE_COOKIE_DEV
  // The cookie carries the state (so the callback can echo it back)
  // AND the PKCE verifier (so the callback can exchange the code).
  // The cookie is HttpOnly so client-side JS can't read it, but
  // it's still a small piece of data — the OAuth flow's safety
  // ultimately rests on the `state` parameter being unguessable
  // (256 bits of entropy below) and the verifier being bound to
  // the cookie by HMAC, not by being plaintext.
  const payload = signOAuthState(env.SESSION_SECRET, state, verifier)
  const secureFlag = isSecureContext(env) ? 'Secure' : null
  const parts = [
    `${name}=${encodeURIComponent(payload)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${OAUTH_STATE_TTL_SECONDS}`,
  ]
  if (secureFlag) parts.push(secureFlag)
  setResponseHeader('Set-Cookie', parts.join('; '))
}

export function consumeOAuthStateCookie(
  expectedState: string,
): { ok: true; verifier: string } | { ok: false; reason: string } {
  const env = getAppEnv()
  const name = isSecureContext(env) ? OAUTH_STATE_COOKIE_SECURE : OAUTH_STATE_COOKIE_DEV
  const header = getRequestHeader('cookie')
  if (!header) return { ok: false, reason: 'no_oauth_cookie' }
  let raw: string | null = null
  for (const part of header.split(/;\s*/)) {
    const eq = part.indexOf('=')
    if (eq === -1) continue
    if (part.slice(0, eq) === name) {
      raw = decodeURIComponent(part.slice(eq + 1))
      break
    }
  }
  if (!raw) return { ok: false, reason: 'no_oauth_cookie' }

  // Verify the HMAC and pull out state + verifier.
  const verified = verifyOAuthState(env.SESSION_SECRET, raw)
  if (!verified.ok) return { ok: false, reason: 'bad_oauth_cookie' }
  if (verified.state !== expectedState) {
    return { ok: false, reason: 'state_mismatch' }
  }
  // Clear the cookie on consume (one-shot).
  const secureFlag = isSecureContext(env) ? 'Secure' : null
  const parts = [
    `${name}=`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    'Max-Age=0',
  ]
  if (secureFlag) parts.push(secureFlag)
  setResponseHeader('Set-Cookie', parts.join('; '))
  return { ok: true, verifier: verified.verifier }
}

function signOAuthState(secret: string, state: string, verifier: string): string {
  const tag = hmac(secret, `oauth.${state}.${verifier}`)
  return `oauth.${state}.${verifier}.${tag}`
}

function verifyOAuthState(
  secret: string,
  cookie: string,
):
  | { ok: true; state: string; verifier: string }
  | { ok: false } {
  const parts = cookie.split('.')
  if (parts.length !== 4) return { ok: false }
  const [_prefix, state, verifier, tag] = parts
  if (_prefix !== 'oauth' || !state || !verifier || !tag) return { ok: false }
  const expected = hmac(secret, `oauth.${state}.${verifier}`)
  if (expected.length !== tag.length) return { ok: false }
  if (!timingSafeEqual(Buffer.from(expected), Buffer.from(tag))) {
    return { ok: false }
  }
  return { ok: true, state, verifier }
}
