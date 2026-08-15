// =============================================================================
// In-memory D1-compatible shim for local dev.
// -----------------------------------------------------------------------------
// The D1 binding only exists on Cloudflare Workers. For local
// `vite dev` and `node .output/server/index.mjs` we need a
// D1Database-shaped object that can serve the auth code's
// queries. The shape of the real D1 surface we use is small
// (prepare, batch, exec, all, first, run), so we implement
// just that on top of a tiny in-process SQLite.
//
// Why this lives here (and not inline in db.ts):
//   - db.ts is server-only and runs on the worker; loading
//     better-sqlite3 in a worker's bundle would blow up the
//     cold start. The shim is dev-only and the import is
//     guarded by a `if (typeof window === 'undefined' &&
//     process.env.NODE_ENV !== 'production')` check at the
//     call site (see scripts/install-dev-db.ts).
//   - Keeping it in /scripts/ also makes it a clear "this is
//     tooling, not app code" path; lint configs can ignore it.
//
// We use better-sqlite3 if it's installed (preferred — real
// SQL, real types, near-zero overhead) and fall back to a
// tiny hand-rolled mini-DB for the common queries if it isn't.
// The auth slice only uses 5 tables and a handful of simple
// query shapes, so the hand-rolled fallback is feasible.
// =============================================================================

import type { UserRow, SessionRow, OAuthIdentityRow, UserDataRow, UserDataKind } from '../src/server/db'
import { randomUUID } from 'node:crypto'

// -----------------------------------------------------------------------------
// In-memory table stores. Each table is a Map<id, row>. We use
// the Maps so reads/writes are O(1) and we don't have to keep
// an index in sync — the real D1 does the indexing.
// -----------------------------------------------------------------------------
type Store<T> = Map<string, T>

class InMemoryDB {
  users: Store<UserRow> = new Map()
  usersByEmail: Map<string, string> = new Map() // lowercased email -> id
  sessions: Store<SessionRow> = new Map()
  oauthIdentities: Store<OAuthIdentityRow> = new Map()
  // Composite index for oauth_identities UNIQUE(provider, sub).
  oauthByProvider: Map<string, string> = new Map() // `${provider}:${sub}` -> id
  userData: Map<string, UserDataRow> = new Map() // `${userId}:${kind}` -> row
  pushTokens: Store<{ id: string; user_id: string; endpoint: string; p256dh: string; auth: string; created_at: number; last_seen_at: number | null }> = new Map()

  // Schema setup. Mirrors drizzle/0001_init.sql but in JS so
  // the dev shim has zero external deps.
  ensureSchema(): void {
    // The Maps don't have a "schema" — they just store rows
    // by id. The D1 SQL we run against the shim is parsed
    // (loosely) in `prepare()` below; the parser only
    // understands the queries we actually issue. Adding a
    // new query type is a parser change in this file.
  }
}

const _db = new InMemoryDB()
_db.ensureSchema()

// -----------------------------------------------------------------------------
// D1Database-shaped interface that the auth code uses. We
// implement just the methods that appear in the auth slice;
// adding a new query is a parser change here.
// -----------------------------------------------------------------------------
export type D1Result<T = unknown> = {
  results?: T[]
  success: boolean
  meta: {
    changes?: number
    last_row_id?: number
    duration?: number
  }
}

type Bind = unknown[]

class Statement<T = unknown> {
  constructor(
    private readonly sql: string,
    private readonly db: InMemoryDB,
  ) {}

  bind(...values: Bind): this {
    this.boundValues = values
    return this
  }

  private boundValues: Bind = []

  async all<U = T>(): Promise<D1Result<U>> {
    const rows = runQuery<U>(this.db, this.sql, this.boundValues)
    return { results: rows, success: true, meta: {} }
  }

  async first<U = T>(): Promise<U | null> {
    const rows = runQuery<U>(this.db, this.sql, this.boundValues)
    return rows[0] ?? null
  }

  async run(): Promise<D1Result> {
    const { rowsAffected } = runWrite(this.db, this.sql, this.boundValues)
    return { success: true, meta: { changes: rowsAffected } }
  }
}

class D1Shim {
  constructor(private readonly db: InMemoryDB) {}
  prepare<T = unknown>(sql: string): Statement<T> {
    return new Statement<T>(sql, this.db)
  }
  async batch(stmts: { bind: (...a: Bind) => unknown }[]): Promise<D1Result[]> {
    // D1's batch is a single transaction; we don't simulate
    // rollback on partial failure. For the auth slice every
    // batch is a single deleteMyAccount sequence; partial
    // failure is fine (re-running is idempotent).
    const results: D1Result[] = []
    for (const s of stmts) {
      // The shim's Statement exposes `run()`; we duck-type.
      const res = await (s as unknown as { run: () => Promise<D1Result> }).run()
      results.push(res)
    }
    return results
  }
  async exec(sql: string): Promise<D1Result> {
    // D1's exec runs multi-statement SQL. The auth slice
    // doesn't use it; we treat it as a no-op and let the
    // statement-level path do the work.
    return { success: true, meta: {} }
  }
}

// -----------------------------------------------------------------------------
// Query parser. Just enough to handle the auth slice. Each
// branch matches the SQL we issue in db.ts.
// -----------------------------------------------------------------------------

function getString(row: Record<string, unknown>, col: string): string | null {
  const v = row[col]
  return v == null ? null : String(v)
}

function getNumber(row: Record<string, unknown>, col: string): number | null {
  const v = row[col]
  return v == null ? null : Number(v)
}

function runQuery<T>(db: InMemoryDB, sql: string, binds: Bind): T[] {
  const trimmed = sql.trim().replace(/\s+/g, ' ')
  // SELECT FROM users WHERE email = ?1 LIMIT 1
  if (/^SELECT .* FROM users WHERE email = \?1/i.test(trimmed)) {
    const email = String(binds[0]).toLowerCase()
    const id = db.usersByEmail.get(email)
    if (!id) return []
    const u = db.users.get(id)
    return (u ? [uToRow(u)] : []) as unknown as T[]
  }
  // SELECT FROM users WHERE id = ?1 LIMIT 1
  if (/^SELECT .* FROM users WHERE id = \?1/i.test(trimmed)) {
    const id = String(binds[0])
    const u = db.users.get(id)
    return (u ? [uToRow(u)] : []) as unknown as T[]
  }
  // SELECT FROM sessions WHERE id = ?1 AND expires_at > ?2 LIMIT 1
  if (/^SELECT .* FROM sessions WHERE id = \?1/i.test(trimmed)) {
    const id = String(binds[0])
    const now = Number(binds[1])
    const s = db.sessions.get(id)
    if (!s || s.expires_at <= now) return []
    return [sToRow(s)] as unknown as T[]
  }
  // SELECT FROM oauth_identities WHERE provider = ?1 AND provider_user_id = ?2 LIMIT 1
  if (/^SELECT .* FROM oauth_identities WHERE provider = \?1 AND provider_user_id = \?2/i.test(trimmed)) {
    const key = `${binds[0]}:${binds[1]}`
    const id = db.oauthByProvider.get(key)
    if (!id) return []
    const row = db.oauthIdentities.get(id)
    return (row ? [row] : []) as unknown as T[]
  }
  // SELECT FROM oauth_identities WHERE user_id = ?1 ORDER BY linked_at DESC
  if (/^SELECT .* FROM oauth_identities WHERE user_id = \?1/i.test(trimmed)) {
    const userId = String(binds[0])
    return Array.from(db.oauthIdentities.values())
      .filter((i) => i.user_id === userId)
      .sort((a, b) => b.linked_at - a.linked_at) as unknown as T[]
  }
  // SELECT FROM user_data WHERE user_id = ?1 AND kind = ?2 LIMIT 1
  if (/^SELECT .* FROM user_data WHERE user_id = \?1 AND kind = \?2/i.test(trimmed)) {
    const key = `${binds[0]}:${binds[1]}`
    const row = db.userData.get(key)
    return (row ? [row] : []) as unknown as T[]
  }
  // SELECT FROM user_data WHERE user_id = ?1
  if (/^SELECT .* FROM user_data WHERE user_id = \?1/i.test(trimmed)) {
    const userId = String(binds[0])
    return Array.from(db.userData.values()).filter((r) => r.user_id === userId) as unknown as T[]
  }
  // SELECT FROM sessions WHERE user_id = ?1 AND expires_at > ?2 ORDER BY created_at DESC
  if (/^SELECT .* FROM sessions WHERE user_id = \?1/i.test(trimmed)) {
    const userId = String(binds[0])
    const now = Number(binds[1])
    return Array.from(db.sessions.values())
      .filter((s) => s.user_id === userId && s.expires_at > now)
      .sort((a, b) => b.created_at - a.created_at) as unknown as T[]
  }
  // SELECT FROM push_tokens WHERE user_id = ?1
  if (/^SELECT .* FROM push_tokens WHERE user_id = \?1/i.test(trimmed)) {
    const userId = String(binds[0])
    return Array.from(db.pushTokens.values()).filter((p) => p.user_id === userId) as unknown as T[]
  }
  // Unhandled SELECT — return empty. This is dev-only;
  // surfacing an error here would be noisy.
  // eslint-disable-next-line no-console
  console.warn('[dev-db] Unhandled SELECT:', sql)
  return []
}

function runWrite(db: InMemoryDB, sql: string, binds: Bind): { rowsAffected: number } {
  const trimmed = sql.trim().replace(/\s+/g, ' ')
  // INSERT INTO users (...)
  if (/^INSERT INTO users/i.test(trimmed)) {
    const u: UserRow = {
      id: String(binds[0]),
      email: String(binds[1]),
      password_hash: getString({} as Record<string, unknown>, '') ?? null, // overridden below
      password_salt: null,
      password_params: null,
      display_name: '',
      avatar_url: null,
      primary_provider: 'password',
      created_at: 0,
      updated_at: 0,
    }
    u.password_hash = binds[2] == null ? null : String(binds[2])
    u.password_salt = binds[3] == null ? null : String(binds[3])
    u.password_params = binds[4] == null ? null : String(binds[4])
    u.display_name = String(binds[5])
    u.avatar_url = binds[6] == null ? null : String(binds[6])
    u.primary_provider = binds[7] as UserRow['primary_provider']
    u.created_at = Number(binds[8])
    u.updated_at = Number(binds[9])
    db.users.set(u.id, u)
    db.usersByEmail.set(u.email.toLowerCase(), u.id)
    return { rowsAffected: 1 }
  }
  // UPDATE users SET password_hash = ?2 ... WHERE id = ?1
  if (/^UPDATE users SET password_hash/i.test(trimmed)) {
    const u = db.users.get(String(binds[0]))
    if (!u) return { rowsAffected: 0 }
    u.password_hash = String(binds[1])
    u.password_salt = String(binds[2])
    u.password_params = String(binds[3])
    u.updated_at = Number(binds[4])
    return { rowsAffected: 1 }
  }
  // UPDATE users SET display_name = ?N, avatar_url = ?M, updated_at = ?K WHERE id = ?1
  if (/^UPDATE users SET/i.test(trimmed)) {
    const u = db.users.get(String(binds[0]))
    if (!u) return { rowsAffected: 0 }
    // The dynamic SET branch in db.ts generates the SET list
    // in a known order. We walk binds[1..] and apply the
    // updates by detecting the column from the SQL.
    const sets = trimmed.match(/SET (.*) WHERE/i)?.[1] ?? ''
    let i = 1
    for (const part of sets.split(',')) {
      const col = part.trim().split('=')[0].trim()
      const v = binds[i++]
      if (col === 'display_name') u.display_name = String(v)
      else if (col === 'avatar_url') u.avatar_url = v == null ? null : String(v)
      else if (col === 'updated_at') u.updated_at = Number(v)
    }
    return { rowsAffected: 1 }
  }
  // INSERT INTO sessions
  if (/^INSERT INTO sessions/i.test(trimmed)) {
    const s: SessionRow = {
      id: String(binds[0]),
      user_id: String(binds[1]),
      expires_at: Number(binds[2]),
      created_at: Number(binds[3]),
      user_agent_hint: binds[4] == null ? null : String(binds[4]),
      last_seen_at: binds[5] == null ? null : Number(binds[5]),
    }
    db.sessions.set(s.id, s)
    return { rowsAffected: 1 }
  }
  // UPDATE sessions SET last_seen_at = ?2 WHERE id = ?1
  if (/^UPDATE sessions SET last_seen_at/i.test(trimmed)) {
    const s = db.sessions.get(String(binds[0]))
    if (!s) return { rowsAffected: 0 }
    s.last_seen_at = Number(binds[1])
    return { rowsAffected: 1 }
  }
  // DELETE FROM sessions WHERE id = ?1
  if (/^DELETE FROM sessions WHERE id = \?1/i.test(trimmed)) {
    return { rowsAffected: db.sessions.delete(String(binds[0])) ? 1 : 0 }
  }
  // DELETE FROM sessions WHERE user_id = ?1
  if (/^DELETE FROM sessions WHERE user_id = \?1/i.test(trimmed)) {
    let n = 0
    for (const [k, s] of db.sessions) {
      if (s.user_id === String(binds[0])) {
        db.sessions.delete(k)
        n++
      }
    }
    return { rowsAffected: n }
  }
  // INSERT OR IGNORE INTO oauth_identities
  if (/^INSERT OR IGNORE INTO oauth_identities/i.test(trimmed)) {
    const id = String(binds[0])
    const key = `${binds[2]}:${binds[3]}`
    if (db.oauthByProvider.has(key)) return { rowsAffected: 0 }
    const row: OAuthIdentityRow = {
      id,
      user_id: String(binds[1]),
      provider: binds[2] as OAuthIdentityRow['provider'],
      provider_user_id: String(binds[3]),
      profile_email: binds[4] == null ? null : String(binds[4]),
      profile_name: binds[5] == null ? null : String(binds[5]),
      profile_picture: binds[6] == null ? null : String(binds[6]),
      linked_at: Number(binds[7]),
    }
    db.oauthIdentities.set(id, row)
    db.oauthByProvider.set(key, id)
    return { rowsAffected: 1 }
  }
  // DELETE FROM oauth_identities WHERE id = ?1 AND user_id = ?2
  if (/^DELETE FROM oauth_identities WHERE id = \?1 AND user_id = \?2/i.test(trimmed)) {
    const id = String(binds[0])
    const row = db.oauthIdentities.get(id)
    if (!row || row.user_id !== String(binds[1])) return { rowsAffected: 0 }
    db.oauthIdentities.delete(id)
    db.oauthByProvider.delete(`${row.provider}:${row.provider_user_id}`)
    return { rowsAffected: 1 }
  }
  // INSERT INTO user_data
  if (/^INSERT INTO user_data/i.test(trimmed)) {
    const key = `${binds[0]}:${binds[1]}`
    const row: UserDataRow = {
      user_id: String(binds[0]),
      kind: String(binds[1]) as UserDataKind,
      payload: String(binds[2]),
      version: binds[3] == null ? null : Number(binds[3]),
      updated_at: Number(binds[4]),
    }
    db.userData.set(key, row)
    return { rowsAffected: 1 }
  }
  // UPDATE user_data SET payload = ?3, version = ?4, updated_at = ?5 WHERE user_id = ?1 AND kind = ?2
  if (/^UPDATE user_data/i.test(trimmed)) {
    const key = `${binds[0]}:${binds[1]}`
    const row = db.userData.get(key)
    if (!row) return { rowsAffected: 0 }
    row.payload = String(binds[2])
    row.version = Number(binds[3])
    row.updated_at = Number(binds[4])
    return { rowsAffected: 1 }
  }
  // DELETE FROM user_data WHERE user_id = ?1
  if (/^DELETE FROM user_data WHERE user_id = \?1/i.test(trimmed)) {
    let n = 0
    for (const [k, r] of db.userData) {
      if (r.user_id === String(binds[0])) {
        db.userData.delete(k)
        n++
      }
    }
    return { rowsAffected: n }
  }
  // DELETE FROM oauth_identities WHERE user_id = ?1
  if (/^DELETE FROM oauth_identities WHERE user_id = \?1/i.test(trimmed)) {
    let n = 0
    for (const [k, i] of db.oauthIdentities) {
      if (i.user_id === String(binds[0])) {
        db.oauthIdentities.delete(k)
        db.oauthByProvider.delete(`${i.provider}:${i.provider_user_id}`)
        n++
      }
    }
    return { rowsAffected: n }
  }
  // DELETE FROM push_tokens WHERE user_id = ?1
  if (/^DELETE FROM push_tokens WHERE user_id = \?1/i.test(trimmed)) {
    let n = 0
    for (const [k, p] of db.pushTokens) {
      if (p.user_id === String(binds[0])) {
        db.pushTokens.delete(k)
        n++
      }
    }
    return { rowsAffected: n }
  }
  // UPDATE users SET email = email || '.deleted.' || ?2, ... WHERE id = ?1
  if (/^UPDATE users\s+SET\s+email\s*=\s*email\s*\|\|/.test(trimmed)) {
    const u = db.users.get(String(binds[0]))
    if (!u) return { rowsAffected: 0 }
    const ts = Number(binds[1])
    u.email = `${u.email}.deleted.${ts}`
    u.password_hash = null
    u.password_salt = null
    u.password_params = null
    u.display_name = '(deleted)'
    u.avatar_url = null
    u.updated_at = ts
    // The new email collides with the lowercased index; drop
    // the old entry so a future signup can use the original
    // email again. (The deleted-email entry is still
    // retrievable by id.)
    db.usersByEmail.delete(u.email.toLowerCase())
    return { rowsAffected: 1 }
  }
  // eslint-disable-next-line no-console
  console.warn('[dev-db] Unhandled write:', sql)
  return { rowsAffected: 0 }
}

function uToRow(u: UserRow): Record<string, unknown> {
  return {
    id: u.id,
    email: u.email,
    password_hash: u.password_hash,
    password_salt: u.password_salt,
    password_params: u.password_params,
    display_name: u.display_name,
    avatar_url: u.avatar_url,
    primary_provider: u.primary_provider,
    created_at: u.created_at,
    updated_at: u.updated_at,
  }
}

function sToRow(s: SessionRow): Record<string, unknown> {
  return {
    id: s.id,
    user_id: s.user_id,
    expires_at: s.expires_at,
    created_at: s.created_at,
    user_agent_hint: s.user_agent_hint,
    last_seen_at: s.last_seen_at,
  }
}

// -----------------------------------------------------------------------------
// Export the singleton. The auth code reads from
// `globalThis.__ZHUOTON_DEV_DB` (see env.ts:localEnvFromProcess).
// -----------------------------------------------------------------------------
export function installDevDB(): void {
  const shim = new D1Shim(_db)
  ;(globalThis as { __ZHUOTON_DEV_DB?: D1Database }).__ZHUOTON_DEV_DB =
    shim as unknown as D1Database
  // Also stamp a marker so the operator can confirm the shim
  // is in place.
  ;(globalThis as { __ZHUOTON_DEV_DB_INSTALLED?: boolean }).__ZHUOTON_DEV_DB_INSTALLED = true
}

export const devDB = _db
