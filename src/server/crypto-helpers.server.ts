// =============================================================================
// Crypto helpers (server-only).
// -----------------------------------------------------------------------------
// Every `node:crypto` usage in the project is consolidated here. The reason:
//   - `.functions.ts` files (auth.functions.ts, oauth.functions.ts) are
//     entry points callable from the client via `useServerFn`. They must
//     NOT have top-level imports of `node:*` modules — those break the
//     client build (Vite externalizes them but the externalized stub
//     doesn't carry the actual functions).
//   - Other `.server.ts` files (session.server.ts, etc.) are denied in
//     the client bundle by TanStack Start's import protection, so they
//     can use `node:crypto` freely at the top.
//   - The right pattern for `.functions.ts` is to either:
//       (a) replace `node:crypto` calls with Web Crypto / globalThis.crypto
//           when the API is available (randomUUID, getRandomValues), OR
//       (b) use `await import('./crypto-helpers.server')` INSIDE the
//           .handler() callback for things that don't have a Web Crypto
//           equivalent (HMAC, scrypt, PKCE, etc.).
//
// Never import from this file at the top of a `.functions.ts` file or
// any other client-reachable file. If you need a helper from here, do
// the dynamic import inside the `.handler()`.
// =============================================================================

import { createHash, randomBytes } from 'node:crypto'

/**
 * SHA-256 of a UTF-8 string, hex-encoded. Used for hashing
 * password-reset tokens (and any other "we want to verify a
 * value but never store the value itself" pattern). The hex
 * form keeps logs readable; storage uses the raw digest bytes.
 */
export function sha256Hex(s: string): string {
  return createHash('sha256').update(s).digest('hex')
}

/**
 * SHA-256 of a UTF-8 string, base64url-encoded (no padding).
 * Used for the PKCE `code_challenge` per RFC 7636 §4.2:
 *   challenge = BASE64URL(SHA256(verifier))
 * The hex variant above is for things that get logged; this
 * variant is for things that go on the wire as part of an
 * OAuth handshake.
 */
export function sha256Base64Url(s: string): string {
  return createHash('sha256').update(s).digest('base64url')
}

/**
 * A cryptographically random URL-safe string of N bytes
 * (32 bytes => 43-char base64url, 256 bits of entropy). Used
 * for OAuth state, password-reset tokens, PKCE verifiers, etc.
 */
export function randomUrlSafe(bytes: number): string {
  return randomBytes(bytes).toString('base64url')
}

/**
 * Generate a fresh password-reset token. Returns the raw
 * token (for inclusion in the email link) and its SHA-256
 * hash (for storage, so a DB leak doesn't yield valid
 * reset links). 32 bytes of entropy is more than enough —
 * reset tokens are short-lived (15 min window in
 * rate-limit LIMITS) so the search space is irrelevant.
 */
export function newPasswordResetToken(): { raw: string; hash: string } {
  const raw = randomUrlSafe(32)
  const hash = sha256Hex(raw)
  return { raw, hash }
}

/**
 * Generate a fresh PKCE verifier + challenge pair per RFC 7636.
 * The verifier is 32 bytes of base64url-encoded randomness
 * (43 chars, 256 bits of entropy, well within RFC 7636's
 * 43..128 char range). The challenge is SHA-256 of the
 * verifier, base64url-encoded. Both go to Google's
 * `/o/oauth2/v2/auth` (verifier later, challenge first).
 *
 * The verifier alphabet is `[A-Z][a-z][0-9]-._~` — base64url
 * is a subset of that, so any verifier we generate is valid.
 */
export function makePkce(): { verifier: string; challenge: string } {
  const verifier = randomUrlSafe(32)
  const challenge = sha256Base64Url(verifier)
  return { verifier, challenge }
}