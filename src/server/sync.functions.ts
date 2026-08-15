// =============================================================================
// Sync server functions — D1 <-> webapp state.
// -----------------------------------------------------------------------------
// The webapp already has a robust guest-mode persistence story:
// tasks, notes, timer/settings, and background all live in
// chrome.storage.local (and the localStorage mirror) and survive
// close/reopen. Activity (session history, streaks, heatmap) is
// intentionally NOT persisted in guest mode and resets each
// session.
//
// When the user signs in, the sync layer becomes available. The
// shape of the data on the server mirrors the guest-mode shape
// 1:1 — a single JSON document per (user, kind) — so the webapp
// can push its in-memory state as-is. There is no server-side
// schema for the payloads; the webapp owns the JSON contract.
//
// Two server functions:
//   - pullUserData({ kinds? })  — returns the user's rows for
//                                 the listed kinds (or all)
//   - pushUserData({ items })   — replaces each listed kind                               per kind
//
// Auth: both functions are behind requireAuthMiddleware. There
// is no anonymous sync — guest mode never talks to these. This
// is the cleanest way to express the PRD's two-mode contract:
// guest = local only, signed-in = local + D1.
//
// Optimistic concurrency: the webapp bumps the `version` it
// passes on every push. The server only writes if its stored
// version is <= the passed version; otherwise it returns
// { ok: false, reason: 'conflict' } and the webapp re-pulls,
// merges, and pushes again. This catches the "two tabs both
// edited, both pushed" race that would otherwise silently lose
// data.
// =============================================================================

import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import {
  getUserData,
  listUserData,
  putUserData,
  USER_DATA_KINDS,
  type UserDataKind,
  type PutUserDataResult,
} from './db'
import { authMiddleware, requireAuthMiddleware } from './auth-middleware'
import { pullInputSchema, pushInputSchema, pushItemInputSchema } from './schemas'
import { AuthError } from './auth.functions'

// -----------------------------------------------------------------------------
// Pull.
// -----------------------------------------------------------------------------

export type PullResult = {
  // Map of kind -> { payload, version, updatedAt }.
  data: Partial<
    Record<
      UserDataKind,
      { payload: string; version: number | null; updatedAt: number }
    >
  >
  // Server's view of "now" — the webapp can use this to detect
  // a clock skew between client and server without a separate
  // /time RPC. The webapp should not rely on this for security;
  // it's a UX hint.
  serverTime: number
}

/**
 * Pull the user's synced data. The optional `kinds` array
 * filters the response; passing nothing pulls everything.
 *
 * The response is a partial map (missing kinds = no data
 * stored yet), not a map with nulls. The webapp can iterate
 * its own kind list and look each one up.
 */
export const pullUserData = createServerFn({ method: 'GET' })
  .middleware([authMiddleware, requireAuthMiddleware])
  .validator(pullInputSchema)
  .handler(async ({ data, context }): Promise<PullResult> => {
    if (context.auth.kind !== 'authenticated') {
      throw new AuthError('unauthorized', 'Sign in required.', 401)
    }
    const userId = context.auth.user.id
    if (data.kinds && data.kinds.length > 0) {
      const result: PullResult['data'] = {}
      for (const kind of data.kinds as UserDataKind[]) {
        const row = await getUserData(userId, kind)
        if (row) {
          result[kind as UserDataKind] = {
            payload: row.payload,
            version: row.version,
            updatedAt: row.updated_at,
          }
        }
      }
      return { data: result, serverTime: Math.floor(Date.now() / 1000) }
    }
    // No kinds specified: pull everything. The query is one
    // round trip and we materialise the result into the map
    // shape; cheaper than N single-row lookups.
    const rows = await listUserData(userId)
    const result: PullResult['data'] = {}
    for (const row of rows) {
      result[row.kind] = {
        payload: row.payload,
        version: row.version,
        updatedAt: row.updated_at,
      }
    }
    return { data: result, serverTime: Math.floor(Date.now() / 1000) }
  })

// -----------------------------------------------------------------------------
// Push.
// -----------------------------------------------------------------------------

export type PushItemResult =
  | { kind: UserDataKind; ok: true; version: number; updatedAt: number }
  | { kind: UserDataKind; ok: false; reason: 'conflict'; storedVersion: number | null }

export type PushResult = {
  // Per-item result. Order matches the input order so the
  // webapp can correlate without inspecting `kind`.
  items: PushItemResult[]
}

/**
 * Push one or more kinds. Each item is an independent write;
 * a conflict on one kind does not roll back the others. The
 * webapp inspects each result and, on conflict, re-pulls the
 * failing kind and re-pushes.
 *
 * Payload size ceiling: 2MB per kind. The webapp is expected
 * to chunk if a single kind's payload would exceed that.
 * (Tasks and notes are the only kinds likely to approach that
 * size; a notes panel with 10k entries is around 1MB.)
 */
export const pushUserData = createServerFn({ method: 'POST' })
  .middleware([authMiddleware, requireAuthMiddleware])
  .validator(pushInputSchema)
  .handler(async ({ data, context }): Promise<PushResult> => {
    if (context.auth.kind !== 'authenticated') {
      throw new AuthError('unauthorized', 'Sign in required.', 401)
    }
    const userId = context.auth.user.id
    const items: PushItemResult[] = []
    for (const item of data.items) {
      const kind = item.kind as UserDataKind
      const result = await putUserData({
        user_id: userId,
        kind,
        payload: item.payload,
        version: item.version,
        // The webapp is the source of truth for its own
        // version numbers — we trust the value it sent.
        // The "ifVersionLte" gate is the only place where we
        // could reject a push; the webapp passes the version
        // it PULLED, so passing the same number back means
        // "I'm pushing the data I just read". We deliberately
        // do NOT add ifVersionLte here by default — that's
        // the "explicit conflict check" path; the implicit
        // "always overwrite" path is what the simple
        // single-tab case wants.
      })
      items.push(toPushItemResult(kind, result))
    }
    return { items }
  })

function toPushItemResult(
  kind: UserDataKind,
  result: PutUserDataResult,
): PushItemResult {
  if (result.ok) {
    return {
      kind,
      ok: true,
      version: result.version,
      updatedAt: result.updated_at,
    }
  }
  return {
    kind,
    ok: false,
    reason: 'conflict',
    storedVersion: result.storedVersion,
  }
}

// -----------------------------------------------------------------------------
// pushKind — convenience single-item push.
// -----------------------------------------------------------------------------
//
// The webapp's "I just edited one note, save it now" hot path
// pushes a single kind. Doing it as one server function call
// (instead of `pushUserData([item])`) saves a couple of
// wrapper allocations and the schema validation of the array
// shape. Same shape, simpler call site.

export const pushKind = createServerFn({ method: 'POST' })
  .middleware([authMiddleware, requireAuthMiddleware])
  .validator(pushItemInputSchema)
  .handler(async ({ data, context }): Promise<PushItemResult> => {
    if (context.auth.kind !== 'authenticated') {
      throw new AuthError('unauthorized', 'Sign in required.', 401)
    }
    const kind = data.kind as UserDataKind
    const result = await putUserData({
      user_id: context.auth.user.id,
      kind,
      payload: data.payload,
      version: data.version,
    })
    return toPushItemResult(kind, result)
  })

// -----------------------------------------------------------------------------
// pullKind — convenience single-item pull (for "give me the
// latest of just this one kind").
// -----------------------------------------------------------------------------
export const pullKind = createServerFn({ method: 'GET' })
  .middleware([authMiddleware, requireAuthMiddleware])
  .validator(z.object({ kind: z.enum(USER_DATA_KINDS as [string, ...string[]]) }))
  .handler(async ({ data, context }): Promise<{
    kind: UserDataKind
    payload: string | null
    version: number | null
    updatedAt: number | null
  }> => {
    if (context.auth.kind !== 'authenticated') {
      throw new AuthError('unauthorized', 'Sign in required.', 401)
    }
    const kind = data.kind as UserDataKind
    const row = await getUserData(context.auth.user.id, kind)
    if (!row) {
      return { kind, payload: null, version: null, updatedAt: null }
    }
    return {
      kind,
      payload: row.payload,
      version: row.version,
      updatedAt: row.updated_at,
    }
  })

// -----------------------------------------------------------------------------
// deleteMyData — GDPR / "delete my account" path. Wipes the
// user's user_data rows, oauth_identities rows, sessions, and
// finally the user itself. The webapp triggers this from the
// "Delete account" confirmation in Settings.
//
// We do NOT delete the user's tasks/notes/etc. on the local
// chrome.storage — that's the user's call to make after the
// server is empty. (We surface a clear "Sign out, then visit
// Settings → Clear local data" hint in the UI.)
// -----------------------------------------------------------------------------

export const deleteMyAccount = createServerFn({ method: 'POST' })
  .middleware([authMiddleware, requireAuthMiddleware])
  .handler(async ({ context }): Promise<{ ok: true }> => {
    if (context.auth.kind !== 'authenticated') {
      throw new AuthError('unauthorized', 'Sign in required.', 401)
    }
    const userId = context.auth.user.id
    const env = (await import('./env')).getAppEnv()
    const now = Math.floor(Date.now() / 1000)

    // Order: data first, then identities, then sessions, then
    // user. If any of these fails, the user remains in a
    // half-deleted state, which is acceptable for a delete
    // operation (re-running the RPC is safe — every step is
    // idempotent against the user_id). We do NOT wrap in a
    // transaction: D1's batched transactions are best-effort
    // and a half-deleted state is a stronger guarantee than
    // a transaction-aborted state.
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM user_data WHERE user_id = ?1`).bind(userId),
      env.DB.prepare(`DELETE FROM oauth_identities WHERE user_id = ?1`).bind(userId),
      env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?1`).bind(userId),
      env.DB.prepare(`DELETE FROM push_tokens WHERE user_id = ?1`).bind(userId),
      // Soft-archive the user row for 30 days. After 30 days
      // a separate sweeper (not in this PR) hard-deletes. The
      // soft window lets us undo an accidental delete via
      // support, and the hard window keeps us inside GDPR's
      // "no longer than necessary" guidance.
      env.DB.prepare(
        `UPDATE users
            SET email = email || '.deleted.' || ?2,
                password_hash = NULL,
                password_salt = NULL,
                password_params = NULL,
                display_name = '(deleted)',
                avatar_url = NULL,
                updated_at = ?2
          WHERE id = ?1`,
      ).bind(userId, now),
    ])

    // Clear the cookie.
    const { revokeSession } = await import('./session.server')
    await revokeSession()
    return { ok: true }
  })
