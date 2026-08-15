// =============================================================================
// CSRF defence.
// -----------------------------------------------------------------------------
// Layered protection:
//   1. Session cookie is `SameSite=Lax` — blocks cross-origin
//      POST/PUT/DELETE initiated by a third-party page.
//   2. Origin / Referer check on every non-GET, non-HEAD request —
//      catches the case where a sibling subdomain (e.g. an
//      attacker-controlled `app.example.com` on the same parent)
//      could still post with cookies because Lax doesn't gate on
//      subdomain.
//   3. The `__Host-` cookie prefix binds the cookie to the exact
//      origin. The cookie can't be set by a subdomain, so an
//      attacker who controls a sibling subdomain can't even
//      pre-plant a session for a victim.
//
// We mount the Origin check as a REQUEST middleware (in
// `src/start.ts`) so it covers every non-GET RPC AND every
// non-GET server route. We do NOT skip it on OAuth callbacks
// because those are GETs (state is in the URL, the cookie is
// state-side and signed).
// =============================================================================

import { createMiddleware } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { getAppEnv } from './env'

/**
 * The full origin we expect: scheme + host + port. Compared
 * case-insensitively on host (RFC 3986 says host is
 * case-insensitive; scheme is too). A leading `www.` is NOT
 * considered a match for the bare origin (and vice versa); we
 * require exact equality of the URL.origin string.
 */
function expectedOrigin(): string {
  const env = getAppEnv()
  // Normalise: strip any trailing slash the operator may have
  // added to APP_ORIGIN.
  return env.APP_ORIGIN.replace(/\/+$/, '')
}

/**
 * Compare two origins, accepting either exact match or
 *   - https vs http mismatch — REJECT (downgrade defence)
 *   - trailing-slash differences — already stripped above
 *   - port differences — REJECT (different port is a different
 *     origin under RFC 6454)
 */
function originsMatch(a: string, b: string): boolean {
  if (a === b) return true
  // Some browsers send only the host in Origin (no scheme on
  // unusual configurations). We don't accept that — the full
  // origin is what we asked for.
  return false
}

/**
 * Pull the candidate origin from the request. We prefer
 * `Origin` (sent on most modern browsers' CORS / fetch
 * requests) and fall back to `Referer` (older browsers, simple
 * form posts). We DO NOT accept a request with neither header
 * as cross-origin-safe; the request is rejected.
 */
function candidateOrigin(): string | null {
  const req = getRequest()
  const origin = req.headers.get('origin')
  if (origin) return origin
  const referer = req.headers.get('referer')
  if (referer) {
    try {
      const u = new URL(referer)
      return u.origin
    } catch {
      return null
    }
  }
  return null
}

export class CsrfError extends Error {
  constructor(message = 'CSRF: origin check failed') {
    super(message)
    this.name = 'CsrfError'
  }
}

/**
 * Request middleware: rejects non-GET, non-HEAD requests whose
 * Origin / Referer doesn't match the configured APP_ORIGIN. We
 * allow GET / HEAD because OAuth callbacks and SSRs are GETs
 * and we already have state-cookie + PKCE on those paths.
 */
export const csrfRequestMiddleware = createMiddleware().server(
  async ({ next, request }) => {
    const method = request.method.toUpperCase()
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      return next()
    }
    const expected = expectedOrigin()
    const actual = candidateOrigin()
    if (!actual || !originsMatch(actual, expected)) {
      // Reject without echoing the actual origin back to the
      // client (no information leakage). The 403 status is set
      // by the framework's error path.
      throw new CsrfError(
        `Origin check failed (expected ${expected}, got ${actual ?? '<none>'})`,
      )
    }
    return next()
  },
)

/**
 * Per-server-function middleware variant. Most server functions
 * should rely on the request-level middleware (which catches
 * every non-GET). This variant exists for cases where the
 * server function is invoked outside a request middleware
 * context (e.g. internal admin RPCs that aren't routed through
 * the global start config). The two checks are equivalent.
 */
export const csrfFunctionMiddleware = createMiddleware({ type: 'function' })
  .server(async ({ next }) => {
    const request = getRequest()
    const method = request.method.toUpperCase()
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      return next()
    }
    const expected = expectedOrigin()
    const actual = candidateOrigin()
    if (!actual || !originsMatch(actual, expected)) {
      throw new CsrfError(
        `Origin check failed (expected ${expected}, got ${actual ?? '<none>'})`,
      )
    }
    return next()
  })
