// =============================================================================
// Global TanStack Start configuration.
// -----------------------------------------------------------------------------
// This file is loaded by the framework's runtime exactly once at
// boot. Anything declared here runs in the SSR / server-function
// path; client code does not see it.
//
// What we wire up here:
//   1. CSRF request middleware. The Origin/Referer check on every
//      non-GET is the most reliable cross-platform defence we
//      have against CSRF. SameSite=Lax on the session cookie is
//      the second layer; the Origin check catches the cases
//      where Lax isn't enough (sibling subdomains, top-level
//      GET-driven mutations which we never use).
//   2. (Reserved) a request logger. The framework already logs
//      per-request at info level; if we need a structured logger
//      later (pino, logpush), this is the place.
//   3. (Reserved) per-server-function middleware that all
//      authenticated RPCs opt into. Today we attach auth per
//      function (more explicit) — a future "wrap everything"
//      policy can be added here.
// =============================================================================

import { createStart, createMiddleware } from '@tanstack/react-start'
import { csrfRequestMiddleware } from './server/csrf'

/**
 * Per-request structured logger. We log method, URL, and a
 * truncated User-Agent. We do NOT log cookie values or
 * Authorization headers — both are sensitive, both are easy
 * to leak via a misconfigured log shipper.
 */
const requestLogger = createMiddleware().server(async ({ next, request }) => {
  const ua = request.headers.get('user-agent') ?? ''
  console.log(
    JSON.stringify({
      level: 'info',
      msg: 'request',
      method: request.method,
      url: request.url,
      ua: ua.slice(0, 200),
    }),
  )
  return next()
})

export const startInstance = createStart(() => ({
  requestMiddleware: [requestLogger, csrfRequestMiddleware],
  // functionMiddleware intentionally empty — we attach
  // authMiddleware / requireAuthMiddleware per server function
  // so the security boundary is visible at the call site.
  functionMiddleware: [],
}))