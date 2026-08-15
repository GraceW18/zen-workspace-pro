// =============================================================================
// Google OAuth callback route — /api/oauth/google/callback
// -----------------------------------------------------------------------------
// Google redirects the browser here after the user consents.
// The route is a SERVER ROUTE (not a server function) because:
//   1. The browser arrives here via a 302, not a programmatic
//      fetch — server functions are not the right primitive.
//   2. We need full control over the response (302 back to the
//      SPA, with the session cookie set along the way).
//
// The actual work is delegated to
// oauth.functions.ts:handleGoogleOAuthCallback, which handles
// state verification, code exchange, id_token verification,
// identity linking, and session issuance. This file is just
// the request/response adapter.
// =============================================================================

import { createFileRoute } from '@tanstack/react-router'
import { handleGoogleOAuthCallback, googleCallbackInputSchema } from '~/server/oauth.functions'
import { getRequest } from '@tanstack/react-start/server'

export const Route = createFileRoute('/api/oauth/google/callback')({
  server: {
    handlers: {
      GET: async () => {
        const req = getRequest()
        const url = new URL(req.url)
        const params = {
          code: url.searchParams.get('code') ?? '',
          state: url.searchParams.get('state') ?? '',
        }
        // Server-side validation. We don't throw a 500 if the
        // shape is bad — we return a clean error page that
        // tells the user "the OAuth flow didn't complete"
        // without leaking detail.
        const parsed = googleCallbackInputSchema.safeParse(params)
        if (!parsed.success) {
          return htmlResponse(
            400,
            oauthErrorPage(
              'The Google sign-in link is invalid or expired. Please try again.',
            ),
          )
        }
        // Wrapped so any unexpected throw (DB error, missing env,
        // etc.) is logged with full detail BEFORE the framework's
        // own error-swallowing turns it into a generic
        // "Internal Server Error" that hides the real cause from
        // `wrangler tail`. Remove this extra logging once the
        // underlying issue is diagnosed and fixed, if desired.
        let result
        try {
          result = await handleGoogleOAuthCallback(parsed.data)
        } catch (e) {
          console.error(
            '[oauth/google/callback] unhandled error:',
            e instanceof Error ? (e.stack ?? e.message) : String(e),
          )
          return htmlResponse(
            500,
            oauthErrorPage(
              'Something went wrong finishing sign-in. Please try again.',
            ),
          )
        }
        if (result.ok) {
          // 302 back to the SPA. The session cookie was set
          // by the auth functions handler that ran inside
          // handleGoogleOAuthCallback.
          return new Response(null, {
            status: 302,
            headers: { Location: result.redirectTo },
          })
        }
        return htmlResponse(result.status, oauthErrorPage(result.message))
      },
    },
  },
})

/**
 * Build an actual Response object. The framework's route-handler
 * contract (see @tanstack/start-server-core createStartHandler.js
 * `isSpecialResponse`) only recognises a genuine `instanceof
 * Response` (or a redirect helper) as a valid handler result —
 * calling setResponseStatus()/setResponseHeader() as side effects
 * and returning a bare string is NOT enough in this version and
 * silently produces a generic "Internal Server Error" with no
 * useful log, even though every branch here "succeeded."
 */
function htmlResponse(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  })
}

/**
 * Minimal HTML error page. We don't render the SPA shell here
 * because the SPA is React-hydrated and rendering server-side
 * from a route handler is a different code path. A tiny
 * static page with a "back to the app" link is the friendlier
 * default. The page intentionally does NOT echo the
 * underlying error message; we showed it on the dev console
 * via the request logger.
 */
function oauthErrorPage(message: string): string {
  const safe = message
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Sign-in failed</title>
    <style>
      body { font: 14px/1.5 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; padding: 2rem; max-width: 32rem; margin: 4rem auto; color: #1f2937; }
      h1 { font-size: 1.25rem; margin: 0 0 0.5rem; }
      p { margin: 0 0 1.5rem; color: #4b5563; }
      a { color: #2563eb; text-decoration: none; }
      a:hover { text-decoration: underline; }
    </style>
  </head>
  <body>
    <h1>Sign-in failed</h1>
    <p>${safe}</p>
    <p><a href="/">Back to the app</a></p>
  </body>
</html>`
}