import type { D1Result } from "@cloudflare/workers-types";
// =============================================================================
// D1 access layer.
// -----------------------------------------------------------------------------
// The rest of the server code never touches D1 directly — it goes
// through the functions in this file. Centralising the queries here
// has two payoffs:
//   1. The auth functions stay small and obvious; the SQL stays in
//      one place where it's easy to audit (the row-shape comments
//      are easier to write next to the SELECT than scattered across
//      handler files).
//   2. We can swap D1 out for Postgres / SQLite-without-WASM in
//      tests by replacing this module with a mock. The rest of the
//      code is unaware.
//
// D1 has a few quirks worth flagging here:
//   - `.bind(...)` only accepts primitives; pass JSON.stringify'd
//     blobs, not objects.
//   - `.run()` returns `{ meta: { last_row_id, changes } }` for
//     INSERT/UPDATE/DELETE; the column is `last_row_id` (snake_case
//     in the runtime) but in newer bindings you may also see
//     `lastRowId` exposed. We use the snake_case one.
//   - D1's `prepare().first<T>()` returns `T | null`; we wrap that
//     in nullable types here.
//   - There is no `RETURNING` clause support; we follow up SELECTs
//     after INSERTs where we need the new row.
// =============================================================================

import { getAppEnv, type AppEnv } from './env'

// -----------------------------------------------------------------------------
// Row types — mirror drizzle/0001_init.sql exactly.
// -----------------------------------------------------------------------------
// We don't use Drizzle for the auth paths (it adds bundle weight to
// the server bundle and a D1-only schema is small enough that the
// raw SQL is more readable). The sync paths (tasks/notes/etc.) might
// adopt Drizzle later; the row types here are the contract either way.

export type UserRow = {
  id: string
  email: string
  password_hash: string | null
  password_salt: string | null
  password_params: string | null
  display_name: string
  avatar_url: string | null
  primary_provider: 'password' | 'google' | 'microsoft'
  created_at: number
  updated_at: number
}

export type SessionRow = {
  id: string // SHA-256 hex of the raw token
  user_id: string
  expires_at: number
  created_at: number
  user_agent_hint: string | null
  last_seen_at: number | null
}

export type OAuthIdentityRow = {
  id: string
  user_id: string
  provider: 'google' | 'microsoft'
  provider_user_id: string
  profile_email: string | null
  profile_name: string | null
  profile_picture: string | null
  linked_at: number
}

export type UserDataRow = {
  user_id: string
  kind: UserDataKind
  payload: string
  version: number | null
  updated_at: number
}

export type UserDataKind =
  | 'tasks'
  | 'notes'
  | 'timer'
  | 'background'
  | 'activity'
  | 'settings'

/** Whitelist enforced by the sync RPCs. Adding a new kind = add it
 *  here AND in drizzle/0001_init.sql's table comment AND on the
 *  webapp side. We keep this list central so a typo'd kind string
 *  fails closed at the server boundary instead of silently creating
 *  an orphan row. */
export const USER_DATA_KINDS: readonly UserDataKind[] = [
  'tasks',
  'notes',
  'timer',
  'background',
  'activity',
  'settings',
]

function isUserDataKind(s: string): s is UserDataKind {
  return (USER_DATA_KINDS as readonly string[]).includes(s)
}

export function assertUserDataKind(s: string): UserDataKind {
  if (!isUserDataKind(s)) {
    throw new Error(`Unknown user_data kind: ${s}`)
  }
  return s
}

// -----------------------------------------------------------------------------
// Tiny query helper. We do all queries through this so we can plug in
// a "did this actually hit the DB" trace later (pino, logpush, etc.)
// without touching every caller.
// -----------------------------------------------------------------------------
async function query<T>(
  env: AppEnv,
  sql: string,
  binds: readonly unknown[] = [],
): Promise<D1Result<T>> {
  return env.DB.prepare(sql).bind(...binds).all<T>()
}

async function queryOne<T>(
  env: AppEnv,
  sql: string,
  binds: readonly unknown[] = [],
): Promise<T | null> {
  return env.DB.prepare(sql).bind(...binds).first<T>()
}

async function execute(
  env: AppEnv,
  sql: string,
  binds: readonly unknown[] = [],
): Promise<D1Result> {
  return env.DB.prepare(sql).bind(...binds).run()
}

// -----------------------------------------------------------------------------
// Users
// -----------------------------------------------------------------------------

export async function findUserByEmail(
  email: string,
): Promise<UserRow | null> {
  const env = getAppEnv()
  // Email comparison is case-insensitive (RFC 5321 local part is, but
  // the domain is too once you normalise; we lowercase the WHOLE thing
  // to keep the comparison simple and safe for OAuth identities whose
  // provider's email case may differ). The signup flow also lowercases
  // before INSERT so this lookup is consistent.
  return queryOne<UserRow>(
    env,
    `SELECT id, email, password_hash, password_salt, password_params,
            display_name, avatar_url, primary_provider, created_at, updated_at
       FROM users
      WHERE email = ?1
      LIMIT 1`,
    [email.toLowerCase()],
  )
}

export async function findUserById(id: string): Promise<UserRow | null> {
  const env = getAppEnv()
  return queryOne<UserRow>(
    env,
    `SELECT id, email, password_hash, password_salt, password_params,
            display_name, avatar_url, primary_provider, created_at, updated_at
       FROM users
      WHERE id = ?1
      LIMIT 1`,
    [id],
  )
}

export async function insertUser(user: UserRow): Promise<void> {
  const env = getAppEnv()
  await execute(
    env,
    `INSERT INTO users
       (id, email, password_hash, password_salt, password_params,
        display_name, avatar_url, primary_provider, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
    [
      user.id,
      user.email,
      user.password_hash,
      user.password_salt,
      user.password_params,
      user.display_name,
      user.avatar_url,
      user.primary_provider,
      user.created_at,
      user.updated_at,
    ],
  )
}

export async function updateUserPassword(
  userId: string,
  hash: string,
  salt: string,
  params: string,
): Promise<void> {
  const env = getAppEnv()
  await execute(
    env,
    `UPDATE users
        SET password_hash = ?2,
            password_salt = ?3,
            password_params = ?4,
            updated_at = ?5
      WHERE id = ?1`,
    [userId, hash, salt, params, Math.floor(Date.now() / 1000)],
  )
}

export async function updateUserProfile(
  userId: string,
  patch: {
    display_name?: string
    avatar_url?: string | null
  },
): Promise<void> {
  const env = getAppEnv()
  // Build the SET clause dynamically. We never take a column name
  // from the client; the caller picks from a fixed allow-list, so
  // SQL injection isn't on the table, but the dynamic SQL also keeps
  // the audit small (every column that can be patched shows up here).
  const sets: string[] = []
  const binds: unknown[] = []
  if (patch.display_name !== undefined) {
    sets.push(`display_name = ?${binds.length + 2}`)
    binds.push(patch.display_name)
  }
  if (patch.avatar_url !== undefined) {
    sets.push(`avatar_url = ?${binds.length + 2}`)
    binds.push(patch.avatar_url)
  }
  if (sets.length === 0) return
  sets.push(`updated_at = ?${binds.length + 2}`)
  binds.push(Math.floor(Date.now() / 1000))
  await execute(
    env,
    `UPDATE users SET ${sets.join(', ')} WHERE id = ?1`,
    [userId, ...binds],
  )
}

// -----------------------------------------------------------------------------
// Sessions
// -----------------------------------------------------------------------------

export async function insertSession(session: SessionRow): Promise<void> {
  const env = getAppEnv()
  await execute(
    env,
    `INSERT INTO sessions
       (id, user_id, expires_at, created_at, user_agent_hint, last_seen_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
    [
      session.id,
      session.user_id,
      session.expires_at,
      session.created_at,
      session.user_agent_hint,
      session.last_seen_at,
    ],
  )
}

export async function findSession(id: string): Promise<SessionRow | null> {
  const env = getAppEnv()
  return queryOne<SessionRow>(
    env,
    `SELECT id, user_id, expires_at, created_at, user_agent_hint, last_seen_at
       FROM sessions
      WHERE id = ?1
        AND expires_at > ?2
      LIMIT 1`,
    [id, Math.floor(Date.now() / 1000)],
  )
}

export async function touchSession(id: string): Promise<void> {
  const env = getAppEnv()
  // We only update last_seen_at; expiry is a server-side concern and
  // bumping it on every request would amount to a "remember me"
  // sliding window the user did not consent to. A short fixed
  // lifetime (30 days, see session.server.ts) is the simpler contract.
  await execute(
    env,
    `UPDATE sessions SET last_seen_at = ?2 WHERE id = ?1`,
    [id, Math.floor(Date.now() / 1000)],
  )
}

export async function deleteSession(id: string): Promise<void> {
  const env = getAppEnv()
  await execute(env, `DELETE FROM sessions WHERE id = ?1`, [id])
}

export async function deleteAllSessionsForUser(userId: string): Promise<number> {
  const env = getAppEnv()
  const res = await execute(
    env,
    `DELETE FROM sessions WHERE user_id = ?1`,
    [userId],
  )
  return res.meta.changes ?? 0
}

export async function listSessionsForUser(
  userId: string,
): Promise<SessionRow[]> {
  const env = getAppEnv()
  const res = await query<SessionRow>(
    env,
    `SELECT id, user_id, expires_at, created_at, user_agent_hint, last_seen_at
       FROM sessions
      WHERE user_id = ?1
        AND expires_at > ?2
      ORDER BY created_at DESC`,
    [userId, Math.floor(Date.now() / 1000)],
  )
  return res.results ?? []
}

// -----------------------------------------------------------------------------
// OAuth identities
// -----------------------------------------------------------------------------

export async function findOAuthIdentity(
  provider: OAuthIdentityRow['provider'],
  providerUserId: string,
): Promise<OAuthIdentityRow | null> {
  const env = getAppEnv()
  return queryOne<OAuthIdentityRow>(
    env,
    `SELECT id, user_id, provider, provider_user_id,
            profile_email, profile_name, profile_picture, linked_at
       FROM oauth_identities
      WHERE provider = ?1
        AND provider_user_id = ?2
      LIMIT 1`,
    [provider, providerUserId],
  )
}

export async function findOAuthIdentitiesForUser(
  userId: string,
): Promise<OAuthIdentityRow[]> {
  const env = getAppEnv()
  const res = await query<OAuthIdentityRow>(
    env,
    `SELECT id, user_id, provider, provider_user_id,
            profile_email, profile_name, profile_picture, linked_at
       FROM oauth_identities
      WHERE user_id = ?1
      ORDER BY linked_at DESC`,
    [userId],
  )
  return res.results ?? []
}

export async function insertOAuthIdentity(
  identity: OAuthIdentityRow,
): Promise<void> {
  const env = getAppEnv()
  // ON CONFLICT DO NOTHING: re-linking the same provider+sub is
  // idempotent and we don't want to overwrite a fresher profile
  // snapshot. (If the user changes their Google avatar, the new
  // link flow updates profile_picture; the conflict path leaves
  // the existing row alone — which is fine, the existing row is
  // either the same user or has the latest data.)
  await execute(
    env,
    `INSERT OR IGNORE INTO oauth_identities
       (id, user_id, provider, provider_user_id,
        profile_email, profile_name, profile_picture, linked_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
    [
      identity.id,
      identity.user_id,
      identity.provider,
      identity.provider_user_id,
      identity.profile_email,
      identity.profile_name,
      identity.profile_picture,
      identity.linked_at,
    ],
  )
}

export async function deleteOAuthIdentity(
  identityId: string,
  userId: string,
): Promise<void> {
  const env = getAppEnv()
  // userId in the WHERE is the per-tenant guard: a user can only
  // unlink their own identities, even if they manage to guess or
  // obtain an identity id from elsewhere.
  await execute(
    env,
    `DELETE FROM oauth_identities WHERE id = ?1 AND user_id = ?2`,
    [identityId, userId],
  )
}

// -----------------------------------------------------------------------------
// User data (sync target)
// -----------------------------------------------------------------------------

export async function getUserData(
  userId: string,
  kind: UserDataKind,
): Promise<UserDataRow | null> {
  const env = getAppEnv()
  return queryOne<UserDataRow>(
    env,
    `SELECT user_id, kind, payload, version, updated_at
       FROM user_data
      WHERE user_id = ?1
        AND kind = ?2
      LIMIT 1`,
    [userId, kind],
  )
}

export async function listUserData(userId: string): Promise<UserDataRow[]> {
  const env = getAppEnv()
  const res = await query<UserDataRow>(
    env,
    `SELECT user_id, kind, payload, version, updated_at
       FROM user_data
      WHERE user_id = ?1`,
    [userId],
  )
  return res.results ?? []
}

export type PutUserDataInput = {
  user_id: string
  kind: UserDataKind
  payload: string
  version: number | null
  /**
   * Optimistic-concurrency: if provided, the write only happens when
   * the stored version is <= this number. The webapp uses this to
   * avoid a "pull then push" race where two tabs both fetch the
   * same version, both edit, both push — the second push would
   * otherwise silently overwrite the first. With ifVersionLte, the
   * second push rejects and the client re-pulls.
   */
  ifVersionLte?: number
}

export type PutUserDataResult =
  | { ok: true; version: number; updated_at: number }
  | { ok: false; reason: 'conflict'; storedVersion: number | null }

export async function putUserData(
  input: PutUserDataInput,
): Promise<PutUserDataResult> {
  const env = getAppEnv()
  const now = Math.floor(Date.now() / 1000)
  const newVersion = (input.version ?? 0) + 1

  // Two-step write: SELECT (for the version check) then INSERT/UPDATE.
  // D1 has no UPSERT-as-a-single-statement-with-condition, and we
  // can't use a transaction for an optimistic-concurrency check
  // either, so a small race window between the SELECT and the
  // write is acceptable: the worst case is two concurrent writes
  // both pass the check and the later one wins, which is the same
  // as no check at all. The webapp's pull-then-push sequence is
  // serial per-tab (it goes through a single React effect), so the
  // race only happens across tabs and the recovery is "re-pull,
  // merge, push again" which is what the conflict branch drives.
  const existing = await getUserData(input.user_id, input.kind)
  if (input.ifVersionLte !== undefined) {
    const storedV = existing?.version ?? 0
    if (storedV > input.ifVersionLte) {
      return { ok: false, reason: 'conflict', storedVersion: existing?.version ?? null }
    }
  }

  if (existing) {
    await execute(
      env,
      `UPDATE user_data
          SET payload = ?3, version = ?4, updated_at = ?5
        WHERE user_id = ?1 AND kind = ?2`,
      [input.user_id, input.kind, input.payload, newVersion, now],
    )
  } else {
    await execute(
      env,
      `INSERT INTO user_data
         (user_id, kind, payload, version, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5)`,
      [input.user_id, input.kind, input.payload, newVersion, now],
    )
  }
  return { ok: true, version: newVersion, updated_at: now }
}
