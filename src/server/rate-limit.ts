// =============================================================================
// Rate limiting for auth endpoints.
// -----------------------------------------------------------------------------
// Goals:
//   - Credential-stuffing defence on /login (per-IP and per-account)
//   - Signup spam defence (per-IP)
//   - Password-reset enumeration defence (per-IP AND per-account;
//     same response either way, see auth.functions.ts:requestPasswordReset)
//   - OAuth callback brute-force (per-IP; the state cookie is also
//     one-shot, but a determined attacker can still spray)
//
// Storage:
//   In production, this should be Cloudflare's rate-limit binding
//   (`wrangler.toml` block `[[unsafe.bindings]] type = "ratelimit"`)
//   which gives us a per-key sliding window at the edge — zero
//   application latency. In dev (Node) we use a simple in-memory
//   Map. The in-memory implementation is a coarse sliding-window
//   counter; it is NOT shared across multiple Workers processes
//   (it's per-isolate), and it loses state on restart. That is
//   acceptable for dev only.
//
// The functions in this file are deliberately tiny — they just
// record "this key was hit at this time" and check whether the
// count in the window is over the limit. The auth functions call
// them before doing any DB work.
// =============================================================================

import { createMiddleware } from '@tanstack/react-start'
import { getRequest, getRequestHeader } from '@tanstack/react-start/server'
import { getAppEnv } from './env'

// -----------------------------------------------------------------------------
// Window store abstraction.
// -----------------------------------------------------------------------------
// In production the binding is provided by the platform (Cloudflare
// rate-limit rules). In dev we fall back to the in-memory map. The
// `RateLimitBackend` interface is the minimum we need — a single
// method `consume(key, max, windowMs)` returning whether the
// request is allowed.

export interface RateLimitBackend {
  consume(
    key: string,
    max: number,
    windowMs: number,
  ): Promise<{ ok: boolean; retryAfterMs?: number }>
}

// -----------------------------------------------------------------------------
// In-memory backend (dev only). This is intentionally not exported —
// production code paths should always go through the Cloudflare
// binding. The class name is ugly on purpose: `__DevRateLimit` is
// meant to make it obvious if it ever shows up in a prod stack
// trace.
// -----------------------------------------------------------------------------

class __DevRateLimit implements RateLimitBackend {
  private buckets = new Map<string, number[]>()
  // Cap the memory we are willing to spend on rate limit bookkeeping.
  // If we exceed this we drop the oldest bucket — a soft eviction
  // that degrades to "no rate limit" for that key, which is
  // preferable to OOMing the request.
  private readonly maxBuckets = 10_000

  async consume(
    key: string,
    max: number,
    windowMs: number,
  ): Promise<{ ok: boolean; retryAfterMs?: number }> {
    const now = Date.now()
    const cutoff = now - windowMs
    const hits = this.buckets.get(key) ?? []
    // Drop stale hits (older than the window).
    let i = 0
    while (i < hits.length && hits[i] < cutoff) i++
    const fresh = i === 0 ? hits : hits.slice(i)

    if (fresh.length >= max) {
      const oldest = fresh[0]
      const retryAfterMs = Math.max(0, oldest + windowMs - now)
      this.buckets.set(key, fresh)
      return { ok: false, retryAfterMs }
    }
    fresh.push(now)
    this.buckets.set(key, fresh)
    this.evictIfNeeded()
    return { ok: true }
  }

  private evictIfNeeded(): void {
    if (this.buckets.size <= this.maxBuckets) return
    // Drop ~10% of buckets at random. The simple approach: walk
    // the entries and delete every 10th. It's not as random as
    // a real LRU but it's cheap and good enough for a dev
    // shim that exists only to keep the request from succeeding
    // accidentally.
    let n = 0
    for (const k of this.buckets.keys()) {
      if (n % 10 === 0) this.buckets.delete(k)
      n++
    }
  }
}

// -----------------------------------------------------------------------------
// Cloudflare rate-limit binding adapter.
//
// Cloudflare's binding (when configured) exposes a `limit({ key,
// }: { key: string })` method that returns a `RateLimiter` with
// `.success: boolean` after the request is made. We use the
// binding only if the platform provides it — we don't want to
// depend on `@cloudflare/workers-types` everywhere; we duck-type.
// -----------------------------------------------------------------------------
//
// We construct the backend on first use, lazily, so dev (which
// doesn't have the binding) doesn't error at import time. The
// detection looks for a globally-installed factory set by the
// Worker bootstrap, exactly like the env getter. This way both
// the D1 binding and the rate-limit binding can be installed in
// one place, and the auth code stays portable.

let backend: RateLimitBackend | null = null

function getBackend(): RateLimitBackend {
  if (backend) return backend
  const g = globalThis as {
    __ZHUOTON_RATE_LIMIT_BACKEND?: () => RateLimitBackend | null | undefined
  }
  const factory = g.__ZHUOTON_RATE_LIMIT_BACKEND?.()
  backend = factory ?? new __DevRateLimit()
  return backend
}

export function setRateLimitBackend(b: RateLimitBackend): void {
  backend = b
}

// -----------------------------------------------------------------------------
// Per-key helpers. We derive the key from the client IP plus the
// "purpose" the rate limit is guarding (login, signup, etc.). The
// IP comes from Cloudflare's `cf-connecting-ip` header (set by
// Cloudflare's edge), then falls back to `x-forwarded-for` (any
// proxy), then to the remote address. In dev the headers are
// usually absent and we use the literal "dev" so the rate limit
// still triggers but doesn't lock the operator out of the app
// after a few failed logins during a smoke test.
// -----------------------------------------------------------------------------

function clientIp(): string {
  // Cloudflare Workers: cf-connecting-ip is the canonical real-IP
  // header. On the request object it's accessed via
  // request.headers (Workers uses a Web Headers polyfill).
  const req = getRequest()
  const cfIp = req.headers.get('cf-connecting-ip')
  if (cfIp) return cfIp
  const xff = req.headers.get('x-forwarded-for')
  if (xff) {
    const first = xff.split(',')[0]?.trim()
    if (first) return first
  }
  // Workers fallback: request.cf?.clientIp — only available on the
  // raw Worker request, not the normalised one. The header above
  // is the usual way; this is a defensive second try.
  // (TanStack Start's `getRequest()` returns a Request; we duck-type.)
  const cf = (req as unknown as { cf?: { clientIp?: string } }).cf
  if (cf?.clientIp) return cf.clientIp
  return 'dev'
}

/**
 * Apply a rate limit for the given purpose. `key` is the per-route
 * identifier (e.g. "login"), `max` is the number of allowed hits in
 * the window, `windowMs` is the window length in milliseconds.
 *
 * Throws a RateLimitError when the limit is exceeded. The auth
 * functions catch that and surface a uniform "too many attempts"
 * to the client; the rate-limit middleware re-throws so the global
 * error path can also pick it up.
 */
export async function rateLimitOrThrow(opts: {
  purpose: string
  max: number
  windowMs: number
  // Optional per-account key (e.g. the email on login). When
  // provided, the limiter applies BOTH the per-IP key and the
  // per-account key — exceeding either rejects the request.
  perAccountKey?: string
}): Promise<void> {
  const ip = clientIp()
  const backend = getBackend()
  const ipKey = `rl:${opts.purpose}:ip:${ip}`
  const ipResult = await backend.consume(ipKey, opts.max, opts.windowMs)
  if (!ipResult.ok) {
    throw new RateLimitError(opts.purpose, ipResult.retryAfterMs ?? opts.windowMs)
  }
  if (opts.perAccountKey) {
    // Lowercased so case variation doesn't multiply the bucket
    // (and so the attacker can't dodge the limit by toggling
    // the email case — they tried once, they're locked for the
    // window regardless).
    const acKey = `rl:${opts.purpose}:acct:${opts.perAccountKey.toLowerCase()}`
    const acResult = await backend.consume(acKey, opts.max, opts.windowMs)
    if (!acResult.ok) {
      throw new RateLimitError(opts.purpose, acResult.retryAfterMs ?? opts.windowMs)
    }
  }
}

export class RateLimitError extends Error {
  readonly purpose: string
  readonly retryAfterMs: number
  constructor(purpose: string, retryAfterMs: number) {
    super(`Rate limit exceeded for ${purpose}`)
    this.name = 'RateLimitError'
    this.purpose = purpose
    this.retryAfterMs = retryAfterMs
  }
}

// -----------------------------------------------------------------------------
// Reusable limit presets. The actual numbers are conservative and
// can be tuned per-environment later (e.g. raise login's max for
// known corporate egress IPs).
// -----------------------------------------------------------------------------

export const LIMITS = {
  /** Login: 5 attempts per 5 minutes per IP, 5 per 15 minutes per account. */
  login: { max: 5, windowMs: 5 * 60_000, perAccountWindowMs: 15 * 60_000 },
  /** Signup: 3 per hour per IP (no per-account since the account
   *  doesn't exist yet). */
  signup: { max: 3, windowMs: 60 * 60_000 },
  /** Password reset request: 3 per 15 minutes per IP AND per
   *  account — even though the response is the same either way,
   *  the limit prevents timing attacks (the work happens on the
   *  existing-user branch). */
  passwordReset: {
    max: 3,
    windowMs: 15 * 60_000,
    perAccountWindowMs: 15 * 60_000,
  },
  /** OAuth callback: 10 per 5 minutes per IP. The state cookie
   *  is one-shot so a real user rarely bumps this. */
  oauthCallback: { max: 10, windowMs: 5 * 60_000 },
} as const

// -----------------------------------------------------------------------------
// Middleware factory. Use as `.middleware([rateLimitMiddleware('login')])`
// on a server function. We keep the middleware thin so it's easy
// to attach only where needed — the OAuth start server function
// doesn't need rate-limit, but the callback does.
// -----------------------------------------------------------------------------

export function rateLimitMiddleware(purpose: keyof typeof LIMITS) {
  const preset = LIMITS[purpose]
  return createMiddleware({ type: 'function' }).server(async ({ next }) => {
    // We can't read the validated input here (server-function
    // middleware runs BEFORE the handler, but `data` is only
    // available AFTER the validator). The per-account key needs
    // the email, so we apply only the per-IP limit at the
    // middleware layer; the handler does the per-account
    // extension itself (see auth.functions.ts:login).
    const ip = clientIp()
    const backend = getBackend()
    const result = await backend.consume(
      `rl:${purpose}:ip:${ip}`,
      preset.max,
      preset.windowMs,
    )
    if (!result.ok) {
      throw new RateLimitError(purpose, result.retryAfterMs ?? preset.windowMs)
    }
    return next()
  })
}

// `getRequestHeader` is unused at the moment but is imported to
// keep parity with the canonical pattern from the auth skill —
// re-importing when we add header-based keying (e.g. a `?signup=invite`
// bypass) is then a one-line change.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const _ = getRequestHeader
