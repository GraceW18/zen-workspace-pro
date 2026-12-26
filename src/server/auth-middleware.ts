// =============================================================================
// Server-function middleware that resolves the current session.
// -----------------------------------------------------------------------------
// Usage:
//   createServerFn({ method: 'GET' })
//     .middleware([authMiddleware])
//     .handler(async ({ context }) => {
//       // context.session is { userId, email, displayName, ... }
//     })
//
// What it does NOT do:
//   - It does NOT throw if the user is signed out. Server functions
//     that require a session attach `requireAuthMiddleware` (below)
//     instead. This split lets a "current user" loader return
//     `{ mode: 'guest' }` for signed-out visitors and the full
//     user object for signed-in ones, which is what the React
//     tree needs to render the right header chrome.
//   - It does NOT bind the session to a specific user agent. The
//     session row's user_agent_hint is recorded at issue time and
//     is purely informational; we don't reject mismatches because
//     user agents change constantly (mobile + desktop, browser
//     upgrades, etc.) and tying the cookie to one would be a
//     support burden.
// =============================================================================

import { createMiddleware, createServerOnlyFn } from '@tanstack/react-start'
import { resolveSession, type ResolvedSession } from './session.server'
import { findUserById, findOAuthIdentitiesForUser } from './db'
import { getRequest } from '@tanstack/react-start/server'

export type AuthContext =
  | { kind: 'anonymous' }
  | { kind: 'authenticated'; user: AuthenticatedUser; session: ResolvedSession }

export type AuthenticatedUser = {
  id: string
  email: string
  displayName: string
  avatarUrl: string | null
  primaryProvider: 'password' | 'google' | 'microsoft'
  linkedProviders: {
    provider: 'google' | 'microsoft'
    profileEmail: string | null
    profileName: string | null
    linkedAt: number
  }[]
  createdAt: number
}

/**
 * Resolve the session (if any) and put it on the server-function
 * context. Handlers that need a guaranteed-authenticated user
 * should chain `requireAuthMiddleware` on top.
 */
export const authMiddleware = createMiddleware({ type: 'function' }).server(
  async ({ next }) => {
    const session = await resolveSession()
    if (!session) {
      return next({ context: { auth: { kind: 'anonymous' } as AuthContext } })
    }
    const userRow = await findUserById(session.userId)
    if (!userRow) {
      // Session pointed at a user that no longer exists (e.g.
      // account deletion completed while a cookie was still
      // valid). Treat as anonymous AND clear the stale cookie.
      // We re-resolve to find the token so we can revoke.
      const { revokeSession } = await import('./session.server')
      await revokeSession()
      return next({ context: { auth: { kind: 'anonymous' } as AuthContext } })
    }
    const identities = await findOAuthIdentitiesForUser(userRow.id)
    const auth: AuthContext = {
      kind: 'authenticated',
      session,
      user: {
        id: userRow.id,
        email: userRow.email,
        displayName: userRow.display_name,
        avatarUrl: userRow.avatar_url,
        primaryProvider: userRow.primary_provider,
        linkedProviders: identities.map((i) => ({
          provider: i.provider,
          profileEmail: i.profile_email,
          profileName: i.profile_name,
          linkedAt: i.linked_at,
        })),
        createdAt: userRow.created_at,
      },
    }
    return next({ context: { auth: auth as AuthContext } })
  },
)

/**
 * Reject if not signed in. Use as `.middleware([authMiddleware,
 * requireAuthMiddleware])` on any server function that reads or
 * mutates private data. The thrown error propagates to the
 * client as a 401 from the framework's error path; the React
 * tree should redirect on that signal in its error boundary.
 */
export const requireAuthMiddleware = createMiddleware({ type: 'function' })
  .middleware([authMiddleware])
  .server(async ({ next, context }) => {
    if (context.auth.kind !== 'authenticated') {
      throw new UnauthorizedError('Sign in required.')
    }
    return next()
  })

export class UnauthorizedError extends Error {
  readonly status = 401
  constructor(message = 'Sign in required.') {
    super(message)
    this.name = 'UnauthorizedError'
  }
}

/** Best-effort user-agent hint captured at session issue time.
 *  Truncated to 200 chars so a malicious UA header can't blow up
 *  the DB row. We also strip control characters. */
export const userAgentHint = createServerOnlyFn((): string => {
  const req = getRequest()
  const ua = req.headers.get('user-agent') ?? ''
  return ua
    .replace(/[-]/g, '')
    .slice(0, 200)
})
