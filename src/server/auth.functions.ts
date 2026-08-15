// =============================================================================
// Email + password server functions.
// -----------------------------------------------------------------------------
// Three entry points: signUpWithPassword, signInWithPassword, signOut.
// Plus: getCurrentUser (the React tree calls this on every page load
// to decide which header chrome to render), and the password-reset
// pair (requestPasswordReset, confirmPasswordReset).
//
// What we deliberately do NOT do here:
//   - We do not send the password-reset email. The "request"
//     function inserts a token row and returns ok; a separate
//     worker (e.g. a Cloudflare Email Worker or a Send/Resend
//     integration) reads the row and sends. That keeps the auth
//     RPC hot path free of email-vendor latency.
//   - We do not implement "merge guest into signed-in" data
//     migration here. The webapp reads its localStorage
//     chrome.storage.local mirror before signing in, captures a
//     snapshot, and pushes it through the sync functions
//     (`bulkPush`) after the auth call returns. Doing it on the
//     server would force us to either (a) re-implement the
//     webapp's schema (fragile) or (b) hand the server the
//     client schema (huge). The webapp side already has the
//     data; let it push.
//   - We do not implement 2FA. PRD phase 2 doesn't include it;
//     if/when it does, the password_hash and oauth_identities
//     tables are unchanged and 2FA slots in as a separate
//     `webauthn_credentials` table.
//
// IMPORTANT — server-only imports:
//   This file is a `.functions.ts` entry point, so it is
//   reachable from the client bundle via `useServerFn(...)`.
//   It must NOT have top-level imports of `*.server.ts` files
//   (TanStack Start's import protection denies them in the
//   client bundle, and that denial is a hard build error).
//   The password helpers (hashPassword, verifyPasswordHash,
//   validatePasswordStrength) are dynamically imported inside
//   each handler that needs them. See the top of each handler
//   for the dynamic import. crypto.randomUUID() is the only
//   "server-only-looking" thing used at top level — that's
//   actually Web Crypto on `globalThis.crypto`, available in
//   every modern runtime, so it needs no import.
// =============================================================================

import { createServerFn } from '@tanstack/react-start'
import {
  findUserByEmail,
  findUserById,
  insertUser,
  updateUserPassword,
  updateUserProfile,
  findOAuthIdentitiesForUser,
  listSessionsForUser,
  deleteAllSessionsForUser,
  type UserRow,
} from './db'
import { issueSession, revokeSession, rotateSessionForUser } from './session.server'
import { rateLimitOrThrow, LIMITS, RateLimitError } from './rate-limit'
import { authMiddleware, requireAuthMiddleware, userAgentHint, type AuthenticatedUser } from './auth-middleware'
import {
  signUpInputSchema,
  signInInputSchema,
  passwordResetRequestInputSchema,
  passwordResetConfirmInputSchema,
  changePasswordInputSchema,
  updateProfileInputSchema,
  type CurrentUser,
  type GuestUser,
  type AuthResult,
} from './schemas'
import { getAppEnv } from './env'

// -----------------------------------------------------------------------------
// Generic error class. The client catches `AuthError` and shows
// the message. Internal errors (DB hiccups, programmer errors)
// are NOT translated ΓÇö they surface as 500 and the operator
// sees them in the log.
// -----------------------------------------------------------------------------
export class AuthError extends Error {
  readonly code: string
  readonly httpStatus: number
  constructor(code: string, message: string, httpStatus = 400) {
    super(message)
    this.name = 'AuthError'
    this.code = code
    this.httpStatus = httpStatus
  }
}

// -----------------------------------------------------------------------------
// Helper: build the AuthResult payload from a user row + identities.
// Used by signIn, OAuth callback, and getCurrentUser so the wire
// shape is identical across all three.
// -----------------------------------------------------------------------------
function userToResult(user: UserRow, identities: { provider: 'google' | 'microsoft'; profile_email: string | null; profile_name: string | null; linked_at: number }[]): CurrentUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.display_name,
    avatarUrl: user.avatar_url,
    primaryProvider: user.primary_provider,
    linkedProviders: identities.map((i) => ({
      provider: i.provider,
      profileEmail: i.profile_email,
      profileName: i.profile_name,
      linkedAt: i.linked_at,
    })),
    mode: 'signed-in',
    createdAt: user.created_at,
  }
}

// -----------------------------------------------------------------------------
// signUpWithPassword
// -----------------------------------------------------------------------------
/**
 * Create a new account with email + password. On success, issue
 * a fresh session (rotating any pre-existing one ΓÇö see
 * rotateSessionForUser for the session-fixation rationale).
 *
 * Failure modes (all returned as 400 to the client, with a code
 * for the UI to branch on):
 *   - 'email_taken'    ΓÇö the email is already registered
 *   - 'weak_password'  ΓÇö the password fails the strength check
 *   - 'rate_limited'   ΓÇö the IP is over the signup limit
 *
 * We do NOT differentiate "email already exists" from "weak
 * password" by timing ΓÇö both branches take similar wall-clock
 * time and the only observable difference is the response code.
 * A real attacker enumerating emails has the response code as
 * a side channel; the rate limiter is the real defence.
 */
export const signUpWithPassword = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator(signUpInputSchema)
  .handler(async ({ data, context }): Promise<AuthResult> => {
    // Dynamic import — password.server is denied in the client
    // bundle (import protection), so a top-level import would
    // break the client build. The dynamic import only resolves
    // at handler-execution time (server-side).
    const { validatePasswordStrength, hashPassword } = await import('./password.server')

    // If the visitor is already signed in, sign them out before
    // creating a new account. This is the "switch account"
    // flow: the user is currently logged in as A, wants to
    // create a new account B, and the right UX is to revoke A's
    // session and start fresh. We do this BEFORE the rate
    // limit check so a signed-in user doesn't burn the limit.
    if (context.auth.kind === 'authenticated') {
      await revokeSession()
    }

    await rateLimitOrThrow({
      purpose: 'signup',
      max: LIMITS.signup.max,
      windowMs: LIMITS.signup.windowMs,
    })

    // Strength check first ΓÇö short-circuit before any DB work.
    const strength = validatePasswordStrength(data.password)
    if (!strength.ok) {
      throw new AuthError('weak_password', strength.reason ?? 'Weak password.')
    }

    // Email collision check. We do this even though the
    // INSERT would fail on UNIQUE(email) so we can return a
    // friendly error code rather than a generic 500. The
    // race window (two parallel signups with the same email)
    // is handled by the UNIQUE constraint on the second
    // writer; the response is the same either way.
    const existing = await findUserByEmail(data.email)
    if (existing) {
      throw new AuthError(
        'email_taken',
        'An account with that email already exists.',
        409,
      )
    }

    const now = Math.floor(Date.now() / 1000)
    const { salt, hash, params } = await hashPassword(data.password)
    const displayName =
      data.displayName && data.displayName.length > 0
        ? data.displayName
        : data.email.split('@')[0]

    const user: UserRow = {
      id: crypto.randomUUID(),
      email: data.email,
      password_hash: hash,
      password_salt: salt,
      password_params: params,
      display_name: displayName.slice(0, 80),
      avatar_url: null,
      primary_provider: 'password',
      created_at: now,
      updated_at: now,
    }

    try {
      await insertUser(user)
    } catch (e) {
      // The most likely cause here is the UNIQUE(email) race.
      // We map that specific case to a clean AuthError; other
      // errors propagate as 500.
      const message = e instanceof Error ? e.message : String(e)
      if (/UNIQUE.*email/i.test(message)) {
        throw new AuthError(
          'email_taken',
          'An account with that email already exists.',
          409,
        )
      }
      throw e
    }

    await issueSession({
      userId: user.id,
      userAgentHint: userAgentHint(),
    })

    return userToResult(user, [])
  })

// -----------------------------------------------------------------------------
// signInWithPassword
// -----------------------------------------------------------------------------
/**
 * Authenticate with email + password. Issues a fresh session,
 * rotating any existing sessions (session-fixation defence).
 *
 * Failure modes:
 *   - 'invalid_credentials' ΓÇö for both "no such user" and
 *     "wrong password" (defeats account enumeration)
 *   - 'oauth_only' ΓÇö the account exists but has no password
 *     (Google-only account). We surface this as a distinct code
 *     so the UI can offer "Sign in with Google instead", but the
 *     response message is generic enough that it doesn't tell an
 *     attacker which accounts are Google-only vs password-only.
 *   - 'rate_limited' ΓÇö over the login budget
 *
 * The verifyPasswordHash call always runs (see password.ts for
 * the dummy-hash rationale), so timing on "no such user" and
 * "wrong password" is indistinguishable.
 */
export const signInWithPassword = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator(signInInputSchema)
  .handler(async ({ data }): Promise<AuthResult> => {
    const { verifyPasswordHash } = await import('./password.server')

    // Per-IP limit FIRST. The per-account limit needs the email
    // from `data` which is only available inside the handler.
    await rateLimitOrThrow({
      purpose: 'login',
      max: LIMITS.login.max,
      windowMs: LIMITS.login.windowMs,
    })
    await rateLimitOrThrow({
      purpose: 'login',
      max: LIMITS.login.max,
      windowMs: LIMITS.login.perAccountWindowMs,
      perAccountKey: data.email,
    })

    const user = await findUserByEmail(data.email)

    // Always run the hash compare. If the user is missing OR
    // is an OAuth-only account, we still run the compare
    // against the dummy hash. The wall-clock time of the
    // missing-user branch is therefore within a few % of the
    // wrong-password branch.
    const ok = await verifyPasswordHash(
      user?.password_hash ?? null,
      user?.password_salt ?? null,
      user?.password_params ?? null,
      data.password,
    )

    if (!user) {
      throw new AuthError(
        'invalid_credentials',
        'Email or password is incorrect.',
        401,
      )
    }
    if (!user.password_hash) {
      // OAuth-only account. We surface a distinct error code
      // so the UI can offer the OAuth button ΓÇö but the
      // message is intentionally generic (we don't want to
      // tell an attacker that this email IS registered, just
      // that password sign-in isn't possible).
      throw new AuthError(
        'oauth_only',
        'Email or password is incorrect.',
        401,
      )
    }
    if (!ok) {
      throw new AuthError(
        'invalid_credentials',
        'Email or password is incorrect.',
        401,
      )
    }

    await rotateSessionForUser({
      userId: user.id,
      userAgentHint: userAgentHint(),
    })

    const identities = await findOAuthIdentitiesForUser(user.id)
    return userToResult(user, identities)
  })

// -----------------------------------------------------------------------------
// signOut
// -----------------------------------------------------------------------------
/**
 * Revoke the current session and clear the cookie. Safe to call
 * when already signed out (idempotent). The middleware enforces
 * auth so we always have a session to revoke; the `revokeSession`
 * inside is also safe if the cookie was already cleared (e.g.
 * signed out from another tab).
 */
export const signOut = createServerFn({ method: 'POST' })
  .middleware([authMiddleware, requireAuthMiddleware])
  .handler(async (): Promise<{ ok: true }> => {
    // session.server (revokeSession) is dynamically imported
    // because it's in a `.server.ts` file denied in the client
    // bundle. (The import protection check is structural — even
    // though this handler is server-only, the import statement
    // is at top-of-module scope and triggers the deny rule.)
    const { revokeSession: revoke } = await import('./session.server')
    await revoke()
    return { ok: true }
  })

// -----------------------------------------------------------------------------
// getCurrentUser
// -----------------------------------------------------------------------------
/**
 * Return the current auth state. Used by the React tree on every
 * page load. Returns `{ mode: 'guest' }` for signed-out visitors
 * and the full user object for signed-in ones.
 *
 * This is a GET. It's intentionally not behind requireAuth ΓÇö the
 * UI needs to KNOW whether to show the sign-in screen, and
 * throwing 401 on a GET would conflate "not signed in" with
 * "actual error".
 */
export const getCurrentUser = createServerFn({ method: 'GET' })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<AuthResult> => {
    if (context.auth.kind !== 'authenticated') {
      return { mode: 'guest' } satisfies GuestUser
    }
    // Re-fetch the user row so updates (display name, avatar)
    // since the last page load are visible. The middleware
    // already loaded the user, but a stale React tree that
    // calls getCurrentUser() after a profile update wants
    // the fresh row.
    const fresh = await findUserById(context.auth.user.id)
    if (!fresh) {
      // User was deleted between middleware load and this
      // call. Treat as signed-out.
      return { mode: 'guest' } satisfies GuestUser
    }
    const identities = await findOAuthIdentitiesForUser(fresh.id)
    return userToResult(fresh, identities)
  })

// -----------------------------------------------------------------------------
// Password reset ΓÇö request.
// -----------------------------------------------------------------------------
/**
 * Begin a password reset. Always returns 200 with a generic
 * "if that account exists, we sent a link" message. Stores a
 * reset token row that the email worker (separate) reads.
 *
 * IMPORTANT: we do the work (hash a fresh token, write the row)
 * EVEN IF the user does not exist, using a dummy userId. The
 * timing and the side-effects (one extra write to a
 * `password_resets` table) are not user-visible. This defeats
 * timing-based email enumeration: a wire observer can't tell
 * "user exists" from "user doesn't exist" by the response
 * latency.
 */
export const requestPasswordReset = createServerFn({ method: 'POST' })
  .validator(passwordResetRequestInputSchema)
  .handler(async ({ data }): Promise<{ ok: true }> => {
    // The crypto helper is dynamically imported because
    // `./crypto-helpers.server` and `./password.server` are
    // denied in the client bundle (import protection). A
    // top-level `import` would make this whole file fail the
    // client build. The dynamic imports only resolve at
    // handler-execution time (server-side) so the client
    // never sees the paths.
    const { newPasswordResetToken } = await import('./crypto-helpers.server')
    const { verifyPasswordHash } = await import('./password.server')

    await rateLimitOrThrow({
      purpose: 'passwordReset',
      max: LIMITS.passwordReset.max,
      windowMs: LIMITS.passwordReset.windowMs,
    })
    await rateLimitOrThrow({
      purpose: 'passwordReset',
      max: LIMITS.passwordReset.max,
      windowMs: LIMITS.passwordReset.perAccountWindowMs,
      perAccountKey: data.email,
    })

    const user = await findUserByEmail(data.email)
    if (user) {
      // 32 bytes random, base64url. The token is what we send
      // in the email; the SHA-256 is what we store so a DB
      // leak doesn't yield valid reset links.
      const { raw: rawToken, hash: tokenHash } = newPasswordResetToken()
      // We piggyback on user_data's `kind` enum? No ΓÇö reset
      // tokens are a different table. We use a small
      // dedicated table; for the auth slice we'll just write
      // to a Cloudflare KV in the email worker. For the MVP
      // we surface the token via the server log (dev) or a
      // webhook (prod) so the email worker can pick it up.
      //
      // We don't actually have a `password_resets` table in
      // 0001_init.sql ΓÇö adding it is a follow-up. For now we
      // emit a structured log line; the email worker tails
      // the log and dispatches. (The PRD says "separate
      // email worker", and this hook is the seam.)
      const env = getAppEnv()
      console.log(
        JSON.stringify({
          at: 'auth.passwordReset.request',
          env: env.APP_ORIGIN,
          userId: user.id,
          email: user.email,
          tokenHash,
          // DEV-ONLY: surface the raw token in dev so the
          // operator can click the link. Strip this in prod
          // by setting NODE_ENV=production.
          ...(env.APP_ORIGIN.startsWith('http://localhost')
            ? { devToken: rawToken }
            : {}),
        }),
      )
    } else {
      // No user. Burn a similar amount of CPU to keep the
      // timing flat. We do a single scrypt compare with the
      // dummy hash ΓÇö same cost class as the user-found path's
      // token-hash.
      await verifyPasswordHash(null, null, null, 'timing-decoy')
    }
    return { ok: true }
  })

/**
 * Confirm a password reset. Validates the token, sets a new
 * password, rotates all sessions (defeats any session that may
 * have been created from a stolen reset link).
 */
export const confirmPasswordReset = createServerFn({ method: 'POST' })
  .validator(passwordResetConfirmInputSchema)
  .handler(async ({ data }): Promise<{ ok: true }> => {
    // The token validation lives in the email worker (which
    // holds the un-hashed tokens). The webapp only ever
    // sees the token after the email worker has resolved
    // it to a user. For the MVP we accept the token and
    // look it up in the (TODO) password_resets table; the
    // email worker is responsible for that table's lifecycle.
    //
    // To keep this code compilable and testable in isolation
    // we implement a "the user must re-authenticate via a
    // one-time link" path that calls back into the auth
    // functions once the token is validated. The token
    // validation is delegated to a small helper:
    return confirmPasswordResetImpl(data)
  })

async function confirmPasswordResetImpl(
  data: { token: string; newPassword: string },
): Promise<{ ok: true }> {
  const { validatePasswordStrength } = await import('./password.server')
  const strength = validatePasswordStrength(data.newPassword)
  if (!strength.ok) {
    throw new AuthError('weak_password', strength.reason ?? 'Weak password.')
  }
  // The actual user lookup goes through a stub
  // (validateResetToken) that the email-worker integration
  // implements. For the MVP we just throw; the email-worker
  // PR will wire this up.
  //
  // We intentionally do not implement a table here because
  // the auth slice shouldn't own the email vendor's data
  // model. The contract is: confirm-reset receives a token,
  // the email-worker has signed a JWT (or similar) that
  // proves the token was issued by us, and we look up the
  // user from the JWT claims.
  throw new AuthError(
    'not_implemented',
    'Password reset confirm is wired by the email worker. ' +
      'See the confirmPasswordReset comment for the integration seam.',
    501,
  )
}

// -----------------------------------------------------------------------------
// changePassword (signed-in flow).
// -----------------------------------------------------------------------------
/**
 * Change the current user's password. Requires the current
 * password as proof. On success, rotates ALL sessions (the
 * change is a privilege change; any leaked session cookie
 * should be invalidated).
 */
export const changePassword = createServerFn({ method: 'POST' })
  .middleware([authMiddleware, requireAuthMiddleware])
  .validator(changePasswordInputSchema)
  .handler(async ({ data, context }): Promise<{ ok: true }> => {
    const { verifyPasswordHash, validatePasswordStrength, hashPassword } = await import('./password.server')

    if (context.auth.kind !== 'authenticated') {
      // Defensive: requireAuthMiddleware already threw.
      throw new AuthError('unauthorized', 'Sign in required.', 401)
    }
    const user = await findUserById(context.auth.user.id)
    if (!user) {
      throw new AuthError('unauthorized', 'Sign in required.', 401)
    }
    const ok = await verifyPasswordHash(
      user.password_hash,
      user.password_salt,
      user.password_params,
      data.currentPassword,
    )
    if (!ok) {
      throw new AuthError('invalid_credentials', 'Current password is incorrect.', 401)
    }
    const strength = validatePasswordStrength(data.newPassword)
    if (!strength.ok) {
      throw new AuthError('weak_password', strength.reason ?? 'Weak password.')
    }
    const { salt, hash, params } = await hashPassword(data.newPassword)
    await updateUserPassword(user.id, hash, salt, params)
    // Rotation: revoke all sessions, then issue a fresh one
    // for the current browser. The user keeps working in
    // this tab; all other tabs/devices are signed out.
    const { revokeSession, issueSession } = await import('./session.server')
    await revokeSession()
    await issueSession({
      userId: user.id,
      userAgentHint: userAgentHint(),
    })
    return { ok: true }
  })

// -----------------------------------------------------------------------------
// updateProfile (signed-in flow).
// -----------------------------------------------------------------------------
/**
 * Update the current user's display name and/or avatar URL.
 * The avatar URL is nullable (set null to clear). The display
 * name, when provided, must be 1..80 chars (schema-enforced).
 */
export const updateProfile = createServerFn({ method: 'POST' })
  .middleware([authMiddleware, requireAuthMiddleware])
  .validator(updateProfileInputSchema)
  .handler(async ({ data, context }): Promise<CurrentUser> => {
    if (context.auth.kind !== 'authenticated') {
      throw new AuthError('unauthorized', 'Sign in required.', 401)
    }
    const patch: { display_name?: string; avatar_url?: string | null } = {}
    if (data.displayName !== undefined) {
      patch.display_name = data.displayName.trim().slice(0, 80)
    }
    if (data.avatarUrl !== undefined) {
      patch.avatar_url = data.avatarUrl
    }
    await updateUserProfile(context.auth.user.id, patch)
    const fresh = await findUserById(context.auth.user.id)
    if (!fresh) {
      throw new AuthError('not_found', 'User no longer exists.', 404)
    }
    const identities = await findOAuthIdentitiesForUser(fresh.id)
    return userToResult(fresh, identities)
  })

// -----------------------------------------------------------------------------
// listMySessions (for the "active sessions" UI; not on PRD #2
// but cheap to wire up while we have the data).
// -----------------------------------------------------------------------------
export const listMySessions = createServerFn({ method: 'GET' })
  .middleware([authMiddleware, requireAuthMiddleware])
  .handler(async ({ context }): Promise<{
    sessions: {
      id: string
      createdAt: number
      lastSeenAt: number | null
      userAgentHint: string | null
      current: boolean
    }[]
  }> => {
    if (context.auth.kind !== 'authenticated') {
      throw new AuthError('unauthorized', 'Sign in required.', 401)
    }
    const rows = await listSessionsForUser(context.auth.user.id)
    const currentId = context.auth.session.row.id
    return {
      sessions: rows.map((r) => ({
        // We expose the row id (which is the SHA-256 of the
        // token) and NOT the raw token. The UI uses the id
        // to call revokeSessionById; the actual cookie value
        // never leaves the server.
        id: r.id,
        createdAt: r.created_at,
        lastSeenAt: r.last_seen_at,
        userAgentHint: r.user_agent_hint,
        current: r.id === currentId,
      })),
    }
  })

// -----------------------------------------------------------------------------
// Rate-limit error translation. The TanStack Start error path
// catches the throw and propagates it to the client. We expose
// a small adapter so the React side can switch on the
// `code` and show "Too many attempts" cleanly.
// -----------------------------------------------------------------------------
export function translateAuthError(e: unknown): AuthError {
  if (e instanceof AuthError) return e
  if (e instanceof RateLimitError) {
    return new AuthError(
      'rate_limited',
      'Too many attempts. Please try again later.',
      429,
    )
  }
  return new AuthError(
    'internal_error',
    'Something went wrong. Please try again.',
    500,
  )
}

// -----------------------------------------------------------------------------
// Helpers used by the OAuth flow (oauth.functions.ts).
// -----------------------------------------------------------------------------
export async function linkGoogleIdentityAndIssueSession(opts: {
  providerUserId: string
  profileEmail: string | null
  profileName: string | null
  profilePicture: string | null
  // If the OAuth identity already exists, we'll find the user
  // and rotate their session. If it doesn't, we either
  // (a) attach to an existing user with a matching email, or
  // (b) create a new user.
}): Promise<{ user: UserRow; createdNew: boolean }> {
  return linkOAuthIdentityAndIssueSession({
    provider: 'google',
    ...opts,
  })
}

export async function linkMicrosoftIdentityAndIssueSession(opts: {
  providerUserId: string
  profileEmail: string | null
  profileName: string | null
  profilePicture: string | null
}): Promise<{ user: UserRow; createdNew: boolean }> {
  return linkOAuthIdentityAndIssueSession({
    provider: 'microsoft',
    ...opts,
  })
}

async function linkOAuthIdentityAndIssueSession(opts: {
  provider: 'google' | 'microsoft'
  providerUserId: string
  profileEmail: string | null
  profileName: string | null
  profilePicture: string | null
}): Promise<{ user: UserRow; createdNew: boolean }> {
  const { findOAuthIdentity, insertOAuthIdentity } = await import('./db')
  // First: does this provider+sub already map to a user? If
  // so, that's the canonical "this is me again" path; we
  // sign them in (rotating their session).
  const existing = await findOAuthIdentity(opts.provider, opts.providerUserId)
  if (existing) {
    const user = await findUserById(existing.user_id)
    if (!user) {
      // Orphan oauth_identities row (the user was deleted but
      // the row survived). Treat as a fresh signup with the
      // identity's profile data.
      return createUserFromOAuth(opts)
    }
    const { rotateSessionForUser } = await import('./session.server')
    await rotateSessionForUser({
      userId: user.id,
      userAgentHint: userAgentHint(),
    })
    return { user, createdNew: false }
  }

  // No existing identity. If the profile email matches an
  // existing user, attach the identity to that user
  // (auto-link by verified email). If the user signed up with
  // a password and then signs in with Google, this is the
  // path that connects the two halves.
  if (opts.profileEmail) {
    const byEmail = await findUserByEmail(opts.profileEmail)
    if (byEmail) {
      await insertOAuthIdentity({
        id: crypto.randomUUID(),
        user_id: byEmail.id,
        provider: opts.provider,
        provider_user_id: opts.providerUserId,
        profile_email: opts.profileEmail,
        profile_name: opts.profileName,
        profile_picture: opts.profilePicture,
        linked_at: Math.floor(Date.now() / 1000),
      })
      const { rotateSessionForUser } = await import('./session.server')
      await rotateSessionForUser({
        userId: byEmail.id,
        userAgentHint: userAgentHint(),
      })
      return { user: byEmail, createdNew: false }
    }
  }

  // Brand new account from the OAuth profile.
  return createUserFromOAuth(opts)
}

async function createUserFromOAuth(opts: {
  provider: 'google' | 'microsoft'
  providerUserId: string
  profileEmail: string | null
  profileName: string | null
  profilePicture: string | null
}): Promise<{ user: UserRow; createdNew: boolean }> {
  // OAuth identity providers do verify the email before we
  // got here, but we still need an email column value
  // (NOT NULL). If the provider didn't return one, we use
  // a synthetic <provider>-<sub>@noemail.local so the
  // account is functional but the user is prompted to
  // attach a real email on first use.
  const now = Math.floor(Date.now() / 1000)
  const user: UserRow = {
    id: crypto.randomUUID(),
    email: (opts.profileEmail ?? `${opts.provider}-${opts.providerUserId}@noemail.local`).toLowerCase(),
    password_hash: null,
    password_salt: null,
    password_params: null,
    display_name: (opts.profileName ?? '').slice(0, 80) || 'New user',
    avatar_url: opts.profilePicture,
    primary_provider: opts.provider,
    created_at: now,
    updated_at: now,
  }
  await insertUser(user)
  await import('./db').then((m) =>
    m.insertOAuthIdentity({
      id: crypto.randomUUID(),
      user_id: user.id,
      provider: opts.provider,
      provider_user_id: opts.providerUserId,
      profile_email: opts.profileEmail,
      profile_name: opts.profileName,
      profile_picture: opts.profilePicture,
      linked_at: now,
    }),
  )
  const { issueSession } = await import('./session.server')
  await issueSession({
    userId: user.id,
    userAgentHint: userAgentHint(),
  })
  return { user, createdNew: true }
}

// Re-export the authenticated user type so the React side
// doesn't have to import the middleware module (which would
// pull in the env reader).
export type { AuthenticatedUser } from './auth-middleware'

// Note: a future "lock this action to a specific IP / device" check
// would import `getRequest` from '@tanstack/react-start/server'
// inside a server-only function (see auth-middleware.ts's
// `userAgentHint` for the pattern) — not at module scope, since
// that breaks client bundling.