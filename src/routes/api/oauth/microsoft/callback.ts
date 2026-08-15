// =============================================================================
// Microsoft Entra ID callback route — /api/oauth/microsoft/callback
// -----------------------------------------------------------------------------
// NOT WIRED YET. The button is visible in the UI but the
// Microsoft implementation lands in a follow-up. This route
// exists so the URL is owned by us and the redirect_uri
// registered with Microsoft can match exactly when we're
// ready to flip the switch.
//
// When the wiring lands, this file will be a near-clone of
// the Google callback route — same shape, same error page,
// different delegated handler
// (handleMicrosoftOAuthCallback from oauth.functions.ts).
// =============================================================================

import { createFileRoute } from '@tanstack/react-router'
import {
  handleMicrosoftOAuthCallback,
  googleCallbackInputSchema,
} from '~/server/oauth.functions'
import { getRequest } from '@tanstack/react-start/server'

export const Route = createFileRoute('/api/oauth/microsoft/callback')({
  server: {
    handlers: {
      GET: async () => {
        const req = getRequest()
        const url = new URL(req.url)
        const params = {
          code: url.searchParams.get('code') ?? '',
          state: url.searchParams.get('state') ?? '',
        }
        const parsed = googleCallbackInputSchema.safeParse(params)
        if (!parsed.success) {
          return htmlResponse(400, notEnabledPage())
        }
        const result = await handleMicrosoftOAuthCallback(parsed.data)
        if (result.ok) {
          return new Response(null, {
            status: 302,
            headers: { Location: result.redirectTo },
          })
        }
        return htmlResponse(result.status, notEnabledPage())
      },
    },
  },
})

// See the Google callback route for why this must be a real
// Response object, not a bare string + setResponseStatus side effects.
function htmlResponse(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  })
}

function notEnabledPage(): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Sign-in not available</title>
    <style>
      body { font: 14px/1.5 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; padding: 2rem; max-width: 32rem; margin: 4rem auto; color: #1f2937; }
      h1 { font-size: 1.25rem; margin: 0 0 0.5rem; }
      p { margin: 0 0 1.5rem; color: #4b5563; }
      a { color: #2563eb; text-decoration: none; }
    </style>
  </head>
  <body>
    <h1>Microsoft sign-in isn't enabled yet</h1>
    <p>The button is visible so you can see the layout, but the wiring is coming in a follow-up. Use email + password or Google to sign in for now.</p>
    <p><a href="/">Back to the app</a></p>
  </body>
</html>`
}