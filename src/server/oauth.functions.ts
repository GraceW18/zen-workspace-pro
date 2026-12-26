// =============================================================================
// OAuth server functions — Google (identity-only).
// -----------------------------------------------------------------------------
// Per the PRD: "Google sign-in should be a 'separate lighter-weight
// openid/profile/email-only OAuth flow used purely for identity'."
// That is exactly the OpenID Connect authorization-code flow with
// scopes `openid profile email`. We do NOT ask for Google Calendar,
// Drive, or any other scope. The flow is:
//
//   1. startGoogleOAuth
//      - generates a one-time `state` (256 bits) and a PKCE
//        verifier+challenge (256 bits)
//      - signs both into the short-lived `__Host-oauth` cookie
//      - 302s the browser to Google's /o/oauth2/v2/auth with
//        `scope=openid profile email`, `state`, `code_challenge`,
//        `code_challenge_method=S256`
//
//   2. The user consents (one-time, then silent) at Google, who
//      302s them back to our /api/oauth/google/callback with `code`
//      and `state`.
//
//   3. googleOAuthCallback (server route handler, NOT a server
//      function — see routes below for why)
//      - reads the `__Host-oauth` cookie, verifies the HMAC
//      - confirms the returned `state` matches the signed state
//      - POSTs to https://oauth2.googleapis.com/token with the
//        code, the PKCE verifier, and our client_secret
//      - reads the id_token, verifies the signature against
//        Google's JWKS (we cache the JWKS in-memory for 10 min)
//      - extracts `sub` (the stable user id), `email`,
//        `email_verified`, `name`, `picture`
//      - hands off to auth.functions.ts:linkGoogleIdentityAndIssueSession
//      - 302s the browser back to /?signed-in=google
//
// Microsoft Entra ID (formerly Azure AD) is FREE, so we keep it
// on the roadmap. The button is visible in the UI but the wiring
// is intentionally NOT done yet — see the `startMicrosoftOAuth`
// stub below. When the user is ready, the implementation mirrors
// the Google one with these differences:
//   - endpoints at https://login.microsoftonline.com/{tenant}/oauth2/v2.0/...
//   - common (multi-tenant) tenant id is "common"
//   - JWKS at https://login.microsoftonline.com/{tenant}/discovery/v2.0/keys
//   - the `sub` claim format is opaque per-tenant
//
// IMPORTANT — server-only imports:
//   This file is a `.functions.ts` entry point, so it is
//   reachable from the client bundle via `useServerFn(...)`.
//   It must NOT have top-level imports of `*.server.ts` files
//   (TanStack Start's import protection denies them in the
//   client bundle, and that denial is a hard build error).
//   The crypto helpers (randomUrlSafe, makePkce) and the
//   session.cookie helpers (setOAuthStateCookie,
//   consumeOAuthStateCookie) are dynamically imported inside
//   the handlers/functions that need them. The same applies
//   to any future file that wants to import from this module.
// =============================================================================

import { createServerFn } from '@tanstack/react-start'
// We use `jose` for JWT verification because it works on both
// Node and Cloudflare Workers (it has no Node-specific deps
// beyond WHATWG crypto, which Workers supports natively).
// `node:crypto` does not yet ship a portable `jwtVerify`
// (it landed in Node 23 behind a flag; Workers' node-compat
// shim is behind-the-times). Keeping JWT verification in one
// library means the Google and Microsoft code paths look the
// same.
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose'
import { z } from 'zod'
import {
  getRequest,
  getRequestHeader,
  setResponseHeader,
} from '@tanstack/react-start/server'
import { redirect } from '@tanstack/react-router'
import { getAppEnv, type AppEnv } from './env'
import { rateLimitOrThrow, LIMITS, RateLimitError } from './rate-limit'
import { authMiddleware, requireAuthMiddleware, userAgentHint } from './auth-middleware'
import {
  linkGoogleIdentityAndIssueSession,
  linkMicrosoftIdentityAndIssueSession,
  AuthError,
} from './auth.functions'
import { findOAuthIdentitiesForUser } from './db'

// -----------------------------------------------------------------------------
// Google config.
// -----------------------------------------------------------------------------
//
// `startGoogleOAuth` only reads APP_ORIGIN, GOOGLE_OAUTH_CLIENT_ID,
// and GOOGLE_OAUTH_REDIRECT_URI from env. The callback additionally
// reads GOOGLE_OAUTH_CLIENT_SECRET. We surface a clean error if
// any of those are missing — the typical "forgot to add the env
// var" mistake should fail loud at the first attempt, not at the
// first user's callback.

function googleConfigured(env: AppEnv): boolean {
  return Boolean(
    env.GOOGLE_OAUTH_CLIENT_ID &&
      env.GOOGLE_OAUTH_CLIENT_SECRET &&
      env.GOOGLE_OAUTH_REDIRECT_URI,
  )
}

function googleAuthUrl(env: AppEnv, state: string, challenge: string): string {
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth')
  u.searchParams.set('response_type', 'code')
  u.searchParams.set('client_id', env.GOOGLE_OAUTH_CLIENT_ID)
  u.searchParams.set('redirect_uri', env.GOOGLE_OAUTH_REDIRECT_URI)
  // Per PRD: identity-only. `openid` is the OIDC scope that
  // returns the id_token; `profile` and `email` are the two
  // userinfo scopes that map to standard claims.
  u.searchParams.set('scope', 'openid profile email')
  u.searchParams.set('state', state)
  u.searchParams.set('code_challenge', challenge)
  u.searchParams.set('code_challenge_method', 'S256')
  // `prompt=select_account` keeps the user from being silently
  // signed in as a different Google account on a shared machine.
  u.searchParams.set('prompt', 'select_account')
  // `access_type=offline` would request a refresh token; we
  // don't need one for identity-only. The default `online` is
  // correct here.
  return u.toString()
}

// -----------------------------------------------------------------------------
// startGoogleOAuth — the "Sign in with Google" button calls this
// via a server function. The handler 302s to Google, with the
// state+verifier parked in the short-lived __Host-oauth cookie.
// -----------------------------------------------------------------------------
export const startGoogleOAuth = createServerFn({ method: 'GET' })
  .handler(async (): Promise<never> => {
    const env = getAppEnv()
    if (!googleConfigured(env)) {
      throw new AuthError(
        'oauth_not_configured',
        'Google sign-in is not configured. Set GOOGLE_OAUTH_CLIENT_ID, ' +
          'GOOGLE_OAUTH_CLIENT_SECRET, and GOOGLE_OAUTH_REDIRECT_URI.',
        503,
      )
    }
    // Dynamic imports — the modules are in `.server.ts` files
    // (denied in the client bundle by import protection), so a
    // top-level import would break the client build. The dynamic
    // import only resolves at handler-execution time (server-side).
    const { randomUrlSafe, makePkce } = await import('./crypto-helpers.server')
    const { setOAuthStateCookie } = await import('./session.server')
    const state = randomUrlSafe(32)
    const { verifier, challenge } = makePkce()
    setOAuthStateCookie(state, verifier)
    // The request URL itself is discarded; we 302 to Google.
    throw redirect({
      href: googleAuthUrl(env, state, challenge),
      statusCode: 302,
    })
  })

// -----------------------------------------------------------------------------
// Google token exchange + id_token verification.
// -----------------------------------------------------------------------------
//
// We use jose's `createRemoteJWKSet` for Google, which fetches
// the JWKS once and caches it. The default cache duration is
// 10 minutes (jose's `cacheMaxAge`), which is short enough to
// pick up key rotations within a reasonable window and long
// enough that we don't refetch on every callback.

const GOOGLE_JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/oauth2/v3/certs'),
)

type GoogleIdTokenClaims = JWTPayload & {
  iss: string
  azp?: string
  aud: string
  sub: string
  email?: string
  email_verified?: boolean
  name?: string
  picture?: string
  given_name?: string
  family_name?: string
}

async function verifyGoogleIdToken(idToken: string, env: AppEnv): Promise<GoogleIdTokenClaims> {
  const { payload } = await jwtVerify(idToken, GOOGLE_JWKS, {
    algorithms: ['RS256'],
    audience: env.GOOGLE_OAUTH_CLIENT_ID,
    // Google's `iss` for user-facing flows is one of these two;
    // the openid config returns both. Accepting both is the
    // documented behaviour.
    issuer: ['https://accounts.google.com', 'accounts.google.com'],
  })
  return payload as GoogleIdTokenClaims
}

type GoogleTokenResponse = {
  access_token: string
  expires_in: number
  refresh_token?: string
  scope: string
  token_type: 'Bearer'
  id_token: string
}

async function exchangeGoogleCode(opts: {
  code: string
  verifier: string
  env: AppEnv
}): Promise<GoogleTokenResponse> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: opts.code,
    client_id: opts.env.GOOGLE_OAUTH_CLIENT_ID,
    client_secret: opts.env.GOOGLE_OAUTH_CLIENT_SECRET,
    redirect_uri: opts.env.GOOGLE_OAUTH_REDIRECT_URI,
    code_verifier: opts.verifier,
  })
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`Google token exchange failed: ${res.status} ${text.slice(0, 200)}`)
  }
  return (await res.json()) as GoogleTokenResponse
}

// -----------------------------------------------------------------------------
// Google callback — the actual `?code=...&state=...` handler.
//
// This is implemented as a SERVER ROUTE (not a server function)
// because:
//   1. The browser navigates here with a 302 from Google. The
//      request method is GET; we can't easily start that with
//      a createServerFn() (which is invoked programmatically
//      from React).
//   2. Server routes give us a direct `request` to read the
//      query and the cookie from, with full control over the
//      response (302 back to /).
// We expose a single function `handleGoogleOAuthCallback` so the
// route file (which lives under src/routes/api/oauth/google/
// callback.ts) just imports this and calls it.
// -----------------------------------------------------------------------------

export const googleCallbackInputSchema = z.object({
  code: z.string().min(10).max(2048),
  state: z.string().min(10).max(2048),
})

export type GoogleCallbackInput = z.infer<typeof googleCallbackInputSchema>

export type GoogleCallbackResult =
  | { ok: true; redirectTo: string }
  | { ok: false; status: number; message: string }

export async function handleGoogleOAuthCallback(input: GoogleCallbackInput): Promise<GoogleCallbackResult> {
  const env = getAppEnv()
  if (!googleConfigured(env)) {
    return {
      ok: false,
      status: 503,
      message: 'Google sign-in is not configured.',
    }
  }

  // Rate-limit the callback by IP — Google itself rate-limits,
  // but a determined attacker spraying the endpoint can still
  // cause DB lookups. 10/5min is a comfortable ceiling.
  try {
    await rateLimitOrThrow({
      purpose: 'oauthCallback',
      max: LIMITS.oauthCallback.max,
      windowMs: LIMITS.oauthCallback.windowMs,
    })
  } catch (e) {
    if (e instanceof RateLimitError) {
      return { ok: false, status: 429, message: 'Too many attempts.' }
    }
    throw e
  }

  // Dynamic import — consumeOAuthStateCookie lives in
  // session.server.ts which is denied in the client bundle.
  // See the top-of-file "server-only imports" comment.
  const { consumeOAuthStateCookie } = await import('./session.server')

  // Verify state against the signed cookie. consumeOAuthStateCookie
  // is one-shot (it clears the cookie via Set-Cookie Max-Age=0
  // on the outgoing response); a retry with the same state
  // gets back `no_oauth_cookie`.
  const stateCheck = consumeOAuthStateCookie(input.state)
  if (!stateCheck.ok) {
    return {
      ok: false,
      status: 400,
      message: `OAuth state verification failed: ${stateCheck.reason}`,
    }
  }

  // Exchange the code for tokens.
  let tokens: GoogleTokenResponse
  try {
    tokens = await exchangeGoogleCode({
      code: input.code,
      verifier: stateCheck.verifier,
      env,
    })
  } catch (e) {
    return {
      ok: false,
      status: 502,
      message: e instanceof Error ? e.message : 'Token exchange failed.',
    }
  }

  // Verify the id_token. We deliberately do NOT call the
  // userinfo endpoint — for identity-only flows the id_token
  // carries all the claims we need. (Calling userinfo would
  // also need a separate access_token round-trip and is
  // overkill for openid+profile+email.)
  let claims: GoogleIdTokenClaims
  try {
    claims = await verifyGoogleIdToken(tokens.id_token, env)
  } catch (e) {
    return {
      ok: false,
      status: 401,
      message: e instanceof Error ? e.message : 'id_token verification failed.',
    }
  }

  // Defence-in-depth: even though jwtVerify checked `aud`, we
  // also confirm `email_verified` is true before treating the
  // email as authoritative. (Google marks some test accounts
  // and brand accounts as unverified; we won't auto-link those.)
  if (claims.email && claims.email_verified === false) {
    return {
      ok: false,
      status: 400,
      message:
        'Your Google account email is not verified. Please verify it on Google and try again.',
    }
  }

  // Hand off to the auth.functions helpers. They handle the
  // "new user" vs "existing identity" vs "match by email" cases
  // and issue the session cookie.
  const { user } = await linkGoogleIdentityAndIssueSession({
    providerUserId: claims.sub,
    profileEmail: claims.email ?? null,
    profileName: claims.name ?? null,
    profilePicture: claims.picture ?? null,
  })

  // The page the user lands on after callback. `/app` is the
  // real signed-in workspace route (see src/routes/app.tsx) —
  // there is no separate `/account` page in this app.
  //
  // NOTE: `?signed-in=google` is read by nothing yet client-side
  // (app.tsx/extension.tsx don't check the URL for it) — the
  // "Welcome, X" toast described in the original comment here is
  // aspirational, not wired up. Harmless to leave the param for
  // now; wire up a read of it in app.tsx if/when that toast is
  // built.
  const dest = new URL('/app', env.APP_ORIGIN)
  dest.searchParams.set('signed-in', 'google')
  return { ok: true, redirectTo: dest.toString() }
}

// -----------------------------------------------------------------------------
// Microsoft Entra ID — NOT WIRED YET.
// -----------------------------------------------------------------------------
//
// The button is rendered in the UI but clicking it surfaces a
// "Coming soon" message. The wiring below mirrors Google's and
// will be enabled when the user is ready. Keeping the stub here
// means the code review can confirm the pattern is consistent.

export const startMicrosoftOAuth = createServerFn({ method: 'GET' })
  .handler(async (): Promise<never> => {
    throw new AuthError(
      'not_implemented',
      'Microsoft sign-in is not enabled yet. The button is ' +
        'visible so you can see the layout; the wiring lands in a follow-up. ' +
        '(PRD #2 ships Google only.)',
      501,
    )
  })

// Placeholder so the file's exports stay symmetric and the
// future implementation is a clean drop-in.
export async function handleMicrosoftOAuthCallback(
  input: GoogleCallbackInput,
): Promise<GoogleCallbackResult> {
  // TODO(phase-3): when the Microsoft tenant is configured,
  // implement the Entra ID authorization-code flow:
  //   1. state + PKCE (same as Google)
  //   2. POST to
  //      https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token
  //      with code, client_id, client_secret, redirect_uri,
  //      code_verifier, grant_type=authorization_code
  //   3. Verify the id_token against
  //      https://login.microsoftonline.com/{tenant}/discovery/v2.0/keys
  //   4. Hand off to linkMicrosoftIdentityAndIssueSession
  //   5. Redirect to /?signed-in=microsoft
  // The auth.functions.ts helper already exists; the missing
  // pieces are env vars (MS_ENTRA_TENANT_ID, MS_ENTRA_CLIENT_ID,
  // MS_ENTRA_CLIENT_SECRET, MS_ENTRA_REDIRECT_URI) and the
  // Microsoft JWKS plumbing (same pattern as getGoogleSigningKeys).
  return {
    ok: false,
    status: 501,
    message: 'Microsoft sign-in is not enabled yet.',
  }
}

// -----------------------------------------------------------------------------
// Unlink an OAuth identity. Used by the "Connected accounts" panel
// to remove a provider link. The user must keep at least one way
// to sign in — if removing the identity would leave them with no
// password AND no other linked provider, we reject.
// -----------------------------------------------------------------------------

export const unlinkOAuthIdentity = createServerFn({ method: 'POST' })
  .middleware([authMiddleware, requireAuthMiddleware])
  .validator(z.object({ provider: z.enum(['google', 'microsoft']) }))
  .handler(async ({ data, context }): Promise<{ ok: true }> => {
    if (context.auth.kind !== 'authenticated') {
      throw new AuthError('unauthorized', 'Sign in required.', 401)
    }
    const identities = await findOAuthIdentitiesForUser(context.auth.user.id)
    const target = identities.find((i) => i.provider === data.provider)
    if (!target) {
      // No-op. The user might be unlinking a provider they
      // never linked (e.g. a UI bug). 200 is friendlier than 404.
      return { ok: true }
    }
    // Reject if the user would be left with no sign-in method.
    // We do this by re-fetching the user row to check whether
    // they have a password set.
    const { findUserById, deleteOAuthIdentity } = await import('./db')
    const user = await findUserById(context.auth.user.id)
    if (!user) {
      throw new AuthError('not_found', 'User not found.', 404)
    }
    const remainingProviders = identities.filter(
      (i) => i.provider !== data.provider,
    )
    if (!user.password_hash && remainingProviders.length === 0) {
      throw new AuthError(
        'last_signin_method',
        'You must set a password or link another provider before unlinking this one.',
        400,
      )
    }
    await deleteOAuthIdentity(target.id, context.auth.user.id)
    return { ok: true }
  })

// -----------------------------------------------------------------------------
// Misc. notes.
//
//   The re-export of `OAUTH_STATE_TTL_SECONDS` from session.server
//   that used to live here was removed when we switched to a
//   dynamic import of `consumeOAuthStateCookie` / `setOAuthStateCookie`
//   — see the top-of-file "server-only imports" comment for why.
//   If any consumer needs the TTL constant, they should import
//   it directly from `./session.server` (server-only context only).

// The `findOAuthIdentitiesForUser` import is used in
// unlinkOAuthIdentity; the `userAgentHint` import is reserved
// for the future "Microsoft implements" branch.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const _unused = { findOAuthIdentitiesForUser, userAgentHint }
