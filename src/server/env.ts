import type { D1Database } from "@cloudflare/workers-types";
// =============================================================================
// Per-request env reader.
//
// Why a function and not a module-scope `process.env` read:
//   On Cloudflare Workers, `process.env` is NOT populated from the
//   `[vars]` block in wrangler.toml at module-load time — bindings
//   (secrets, D1, KV) are injected per-request on the `env` argument
//   of the fetch handler. Reading at module scope returns `undefined`
//   and silently breaks the auth flow in production even though dev
//   (Node) works. We resolve env once per request, from the per-request
//   `env` (Workers) or from `process.env` (local Node) — see
//   start-core/auth-server-primitives §"Reading cookies/env at module
//   scope" for the full why.
// =============================================================================

import { getRequest } from '@tanstack/react-start/server'

/**
 * The shape of the env we need. Cloudflare injects this on the
 * worker's `env` argument; locally, we synthesize it from
 * `process.env` in `localEnv()` below.
 */
export type AppEnv = {
  /** HMAC key for signing session cookies. MUST be 32+ bytes random. */
  SESSION_SECRET: string
  /** Cookie flags — set to 'true' in dev over http, 'true' in prod (always https). */
  COOKIE_SECURE: string

  /** Google OAuth (openid+profile+email identity-only flow). */
  GOOGLE_OAUTH_CLIENT_ID: string
  GOOGLE_OAUTH_CLIENT_SECRET: string
  /** Where Google should redirect after consent. Must be allow-listed
   *  in the Google Cloud console. */
  GOOGLE_OAUTH_REDIRECT_URI: string

  /** Microsoft Entra ID (formerly Azure AD). Free tier. The button is
   *  visible but the wiring is intentionally NOT done yet — see
   *  oauth.functions.ts for the placeholder. */
  // MS_ENTRA_TENANT_ID: string
  // MS_ENTRA_CLIENT_ID: string
  // MS_ENTRA_CLIENT_SECRET: string
  // MS_ENTRA_REDIRECT_URI: string

  /** Where the app is served from. Used for OAuth redirect_uri
   *  validation and CSRF origin checks. */
  APP_ORIGIN: string

  /** Cloudflare D1 binding. In dev we substitute an in-memory
   *  implementation so signup/login can be exercised end-to-end
   *  without wrangler. */
  RESEND_API_KEY?: string
  RESET_FROM?: string
  DB: D1Database
}

/**
 * Resolve env for the current request. On Cloudflare, the per-request
 * env is available on the Hono context that TanStack Start surfaces
 * via `getRequest()`. Locally (Node), we fall back to `process.env`.
 *
 * If you ever see a runtime `App env not configured` error, the fix
 * is to make sure the D1 binding is set on the worker (wrangler.toml
 * `[[d1_databases]]`) and the secrets are set via `wrangler secret put`.
 */
export function getAppEnv(): AppEnv {
  // Cloudflare Workers: env is attached to the request context. TanStack
  // Start exposes the underlying request via getRequest(); on Workers
  // the `cf` properties vary by run, but the canonical pattern is to
  // pull env from the platform's per-request store. We try the
  // standard Cloudflare context first, then fall back to a global
  // hook that we set up in src/server/cloudflare-context.ts (the
  // Nitro/Start worker handler installs the binding once at boot).
  const fromCf = readCloudflareEnv()
  if (fromCf) return fromCf

  // Local Node fallback (vite dev, plain `node .output/server/index.mjs`).
  return localEnvFromProcess()
}

/**
 * Cloudflare's per-request env cache. The worker bootstrap (see
 * `cloudflare-context.ts`) sets `globalThis.__ZHUOTON_CF_ENV_GETTER`
 * to a function returning the active request's env. We do the lookup
 * lazily and never at module scope — that way tests, scripts, and
 * the dev server can all run without blowing up.
 */
function readCloudflareEnv(): AppEnv | null {
  const g = globalThis as {
    __ZHUOTON_CF_ENV_GETTER?: () => AppEnv | null | undefined
  }
  const getter = g.__ZHUOTON_CF_ENV_GETTER
  if (typeof getter !== 'function') return null
  const env = getter()
  if (!env) return null
  // Soft-validate the shape — fail loud if SESSION_SECRET is missing
  // rather than silently signing with 'undefined' (which would be a
  // catastrophic, undetectable security bug in production).
  assertEnvShape(env)
  return env
}

function localEnvFromProcess(): AppEnv {
  // We deliberately do NOT default SESSION_SECRET to a hardcoded
  // string. A dev fallback there is a footgun: if a deploy ever
  // ships without setting the secret, every session becomes
  // forgeable with knowledge of the literal. Instead we require
  // it in BOTH dev and prod. For local convenience, run
  //   echo "SESSION_SECRET=$(openssl rand -base64 48)" >> .dev.vars
  // before `vite dev`.
  const sessionSecret = process.env['SESSION_SECRET']
  if (!sessionSecret) {
    throw new Error(
      'SESSION_SECRET is not set. Generate one with ' +
        '`openssl rand -base64 48` and put it in .dev.vars ' +
        '(local) or via `wrangler secret put SESSION_SECRET` (prod).',
    )
  }
  if (sessionSecret.length < 32) {
    throw new Error(
      `SESSION_SECRET is too short (${sessionSecret.length} chars). ` +
        'Use at least 32 bytes of random data.',
    )
  }
  const env = {
    SESSION_SECRET: sessionSecret,
    COOKIE_SECURE: process.env['COOKIE_SECURE'] ?? 'false', // dev runs on http://localhost

    GOOGLE_OAUTH_CLIENT_ID: process.env['GOOGLE_OAUTH_CLIENT_ID'] ?? '',
    GOOGLE_OAUTH_CLIENT_SECRET: process.env['GOOGLE_OAUTH_CLIENT_SECRET'] ?? '',
    GOOGLE_OAUTH_REDIRECT_URI:
      process.env['GOOGLE_OAUTH_REDIRECT_URI'] ?? 'http://localhost:5173/api/oauth/google/callback',

    APP_ORIGIN: process.env['APP_ORIGIN'] ?? 'http://localhost:5173',
    // Local DB: the dev harness (scripts/dev-db.ts) installs a
    // D1-compatible in-memory shim onto `globalThis.__ZHUOTON_DEV_DB`.
    // If it's not there, the auth functions will throw with a clear
    // message; the operator runs `bun run db:dev` first.
    DB: ((globalThis as { __ZHUOTON_DEV_DB?: D1Database }).__ZHUOTON_DEV_DB ??
      new MissingDevDB()) as D1Database,
  }
  assertEnvShape(env)
  return env
}

function assertEnvShape(env: Partial<AppEnv>): asserts env is AppEnv {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 16) {
    throw new Error(
      'App env not configured: SESSION_SECRET is missing or too short. ' +
        'Set it via `wrangler secret put SESSION_SECRET` (or in .dev.vars for local).',
    )
  }
  if (!env.APP_ORIGIN) {
    throw new Error('App env not configured: APP_ORIGIN is required.')
  }
  if (!env.DB) {
    throw new Error('App env not configured: D1 DB binding is missing.')
  }
}

class MissingDevDB {
  prepare(): never {
    throw new Error(
      'D1 binding is not available in this environment. ' +
        'In local dev, run `bun run db:dev` first to install the in-memory shim.',
    )
  }
  // The D1Database interface has many more methods; we only need the
  // ones that throw to be present for TypeScript to be satisfied. The
  // `prepare()` short-circuit above is what every call hits.
  // Class bodies don't allow arbitrary expression statements, so the
  // instance-property assignments must live in a constructor.
  constructor() {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(this as any).batch = () => {
      throw new Error('MissingDevDB: not configured')
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(this as any).exec = () => {
      throw new Error('MissingDevDB: not configured')
    }
  }
}

/** True if the current request should issue Secure cookies. In dev
 *  (http://localhost) Secure must be off; in prod (https) it must be
 *  on. The `__Host-` cookie prefix REQUIRES Secure; we just use
 *  `__Secure-` in dev to keep the same security properties. */
export function isSecureContext(env: AppEnv): boolean {
  return env.COOKIE_SECURE === 'true' || env.APP_ORIGIN.startsWith('https://')
}
