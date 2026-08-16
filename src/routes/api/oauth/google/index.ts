// =============================================================================
// OAuth start route — GET /api/oauth/google
// -----------------------------------------------------------------------------
// Mirror of `startGoogleOAuth` (in src/server/oauth.functions.ts), but
// exposed as a regular file-based route instead of a TanStack Start
// `createServerFn`.
//
// Why this file exists at all:
// The Chrome extension popup loads the webapp at /extension inside an
// iframe. The popup itself lives at chrome-extension://<id>/popup.html,
// so the iframe's TOP-LEVEL origin during the OAuth redirect is
// chrome-extension://. Google's modern origin check sees that, decides
// the request is from a non-registered top-level origin, and returns
// 403 "you do not have access to this page" before the account picker.
// (The webapp in a regular tab works because there the top-level
// origin is http://localhost:5173, which IS the OAuth client's
// registered JS origin.)
//
// The fix is to NOT do the OAuth inside the iframe. Instead, the
// extension popup opens /api/oauth/google in a NEW top-level window
// (chrome.windows.create). The new window's top-level origin becomes
// http://localhost:5173, Google's check passes, the user picks an
// account, and the existing /api/oauth/google/callback handler sets
// the session cookie. The iframe in the popup then refreshes to pick
// up the new session.
//
// We can't use startGoogleOAuth for this because server functions
// live at TanStack Start's internal URLs, not at stable public paths
// the extension can window.open. Mirroring the logic into a regular
// route is the simplest stable seam.
//
// Keep this file in sync with the state-cookie + PKCE setup in
// oauth.functions.ts. If startGoogleOAuth grows new params (e.g.
// additional scopes, login_hint), mirror them here too.
// =============================================================================

import { createFileRoute } from '@tanstack/react-router'
import { getAppEnv } from '~/server/env'
import { rateLimitOrThrow, LIMITS } from '~/server/rate-limit'

function googleConfigured(env: ReturnType<typeof getAppEnv>): boolean {
  return Boolean(
    env.GOOGLE_OAUTH_CLIENT_ID &&
      env.GOOGLE_OAUTH_CLIENT_SECRET &&
      env.GOOGLE_OAUTH_REDIRECT_URI,
  )
}

function googleAuthUrl(
  env: ReturnType<typeof getAppEnv>,
  state: string,
  challenge: string,
): string {
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth')
  u.searchParams.set('response_type', 'code')
  u.searchParams.set('client_id', env.GOOGLE_OAUTH_CLIENT_ID)
  u.searchParams.set('redirect_uri', env.GOOGLE_OAUTH_REDIRECT_URI)
  // Per PRD: identity-only. `openid` returns the id_token; `profile`
  // and `email` map to the standard userinfo claims.
  u.searchParams.set('scope', 'openid profile email')
  u.searchParams.set('state', state)
  u.searchParams.set('code_challenge', challenge)
  u.searchParams.set('code_challenge_method', 'S256')
  // `prompt=select_account` keeps a shared-machine user from being
  // silently signed in as a different Google account.
  u.searchParams.set('prompt', 'select_account')
  return u.toString()
}

export const Route = createFileRoute('/api/oauth/google/')({
  server: {
    handlers: {
      GET: async () => {
        const env = getAppEnv()
        if (!googleConfigured(env)) {
          return new Response(
            'Google sign-in is not configured. Set GOOGLE_OAUTH_CLIENT_ID, ' +
              'GOOGLE_OAUTH_CLIENT_SECRET, and GOOGLE_OAUTH_REDIRECT_URI.',
            {
              status: 503,
              headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            },
          )
        }

        // Reuse the callback's rate-limit bucket. Same shape (per-IP,
        // 10/5min-ish in the original LIMITS object) — sign-in start
        // and callback should share the budget because they're the
        // same logical flow from the attacker's perspective.
        // If your LIMITS already has an oauthStart entry, prefer that.
        const limits =
          (LIMITS as { oauthStart?: { max: number; windowMs: number } }).oauthStart ??
          LIMITS.oauthCallback
        await rateLimitOrThrow({
          purpose: 'oauthStart',
          max: limits.max,
          windowMs: limits.windowMs,
        })

        // Dynamic imports — both modules live in .server.ts files
        // (denied in the client bundle by TanStack Start's import
        // protection). The dynamic import only resolves at handler-
        // execution time, which is server-only.
        const { randomUrlSafe, makePkce } = await import('~/server/crypto-helpers.server')
        const { setOAuthStateCookie } = await import('~/server/session.server')

        const state = randomUrlSafe(32)
        const { verifier, challenge } = makePkce()
        setOAuthStateCookie(state, verifier)

        return new Response(null, {
          status: 302,
          headers: { Location: googleAuthUrl(env, state, challenge) },
        })
      },
    },
  },
})