// =============================================================================
// Cloudflare per-request env bridge.
// -----------------------------------------------------------------------------
// TanStack Start runs on Cloudflare Workers via its Nitro server engine.
// Workers inject the per-request env (secrets, D1, KV, R2) onto the
// platform's request context — but that context is NOT a Node global,
// and a top-level `getRequest().env` read is unreliable across Nitro
// versions and Worker runtimes.
//
// What this file does:
//   1. Defines a small `getCfEnv()` accessor that we use in
//      `src/server/env.ts` to read secrets and D1 inside server
//      functions, where the request's env is reachable.
//   2. The Nitro/Start worker bootstrap calls `installCfEnvGetter()`
//      once at boot, passing a function that returns the active
//      request's env. We stash that on `globalThis` so server
//      functions (which run inside the request scope) can read it
//      synchronously.
//
// Why we don't just use `getRequest().cf`:
//   TanStack Start's `getRequest()` returns the platform-normalised
//   `Request`, which does NOT carry the worker env. The env is
//   available on the surrounding Hono context / Worker fetch
//   handler's third argument. The contract for getting it into our
//   code is to install this getter from the worker bootstrap.
// =============================================================================

import type { AppEnv } from './env'

declare global {
  // eslint-disable-next-line no-var
  var __ZHUOTON_CF_ENV_GETTER: (() => AppEnv | null | undefined) | undefined
}

/**
 * Called from the Worker / Nitro bootstrap exactly once. The argument
 * is a closure that returns the env for the *current* request. The
 * closure MUST return null when called outside a request scope (e.g.
 * during `onScheduled` handlers, alarm triggers, etc.) — those code
 * paths should not attempt to read per-request secrets.
 */
export function installCfEnvGetter(
  getter: () => AppEnv | null | undefined,
): void {
  globalThis.__ZHUOTON_CF_ENV_GETTER = getter
}

/**
 * Convenience for the bootstrap: get the env for the current request,
 * or null if there is no active request. The auth functions call this
 * indirectly via `getAppEnv()` in `env.ts`.
 */
export function getCfEnv(): AppEnv | null {
  const g = globalThis as {
    __ZHUOTON_CF_ENV_GETTER?: () => AppEnv | null | undefined
  }
  const getter = g.__ZHUOTON_CF_ENV_GETTER
  if (typeof getter !== 'function') return null
  return getter() ?? null
}
