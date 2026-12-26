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

import { createStart } from '@tanstack/react-start'
import { csrfRequestMiddleware } from './server/csrf'

export const startInstance = createStart(() => ({
  requestMiddleware: [csrfRequestMiddleware],
  // functionMiddleware intentionally empty — we attach
  // authMiddleware / requireAuthMiddleware per server function
  // so the security boundary is visible at the call site.
  functionMiddleware: [],
}))
