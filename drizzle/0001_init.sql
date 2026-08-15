-- =============================================================================
-- D1 schema (Cloudflare) for Zhuoton auth + sync
-- -----------------------------------------------------------------------------
-- Conventions:
--   - All ids are TEXT (UUIDv4 generated server-side). D1 has no native UUID
--     type; TEXT(36) is fine and lets us drop the index in the same place.
--   - Timestamps are unix epoch seconds (INTEGER). D1 has no DATETIME type
--     either; epoch seconds are unambiguous, locale-free, and trivially
--     comparable. We never store milliseconds.
--   - We do not use FOREIGN KEY constraints. D1 supports them, but the
--     auth-only writes here are single-statement and the constraint adds a
--     write cost we don't need. App-level invariants (every oauth_identity
--     has a user, every session has a user) are enforced in the auth
--     functions, not in the schema.
--   - User data (tasks/notes/timer/background/activity) is keyed by user_id
--     and stores the FULL payload as a JSON TEXT column. The webapp's
--     chrome.storage.local / localStorage state is a single document per
--     user; mirroring that 1:1 as a single JSON blob is simpler than a
--     relational decomposition and makes the pull/push RPCs trivial
--     (one row per kind per user, replaced on write).
-- =============================================================================

CREATE TABLE IF NOT EXISTS users (
  id              TEXT PRIMARY KEY,
  email           TEXT NOT NULL UNIQUE,
  -- password_hash / password_salt are NULL for OAuth-only accounts.
  -- A non-null email + null hash means "this user can ONLY sign in via
  -- the linked oauth_identities rows" — login() must reject password
  -- attempts against them with the same generic error it returns for
  -- any other invalid credential (defeats account-enumeration).
  password_hash   TEXT,
  password_salt   TEXT,
  -- scrypt cost parameters. We capture them per-row so we can rotate
  -- them in the future (re-hash on next successful login) without a
  -- schema migration. NULL for OAuth-only accounts.
  password_params TEXT,         -- JSON: { N, r, p, keylen }
  -- Display name. Defaults to the local part of the email; can be
  -- changed later via a settings server fn. NULL is impossible after
  -- signup — see auth.functions.ts:signUpWithPassword.
  display_name    TEXT NOT NULL,
  -- Avatar URL is optional. Google OAuth populates this from the
  -- `picture` claim; email/password users start with NULL and pick
  -- one later.
  avatar_url      TEXT,
  -- The provider the user used to create the account. We use this to
  -- decide which auth buttons to show as the "primary" in the UI.
  -- 'password' | 'google' | 'microsoft' (Microsoft not wired up yet)
  primary_provider TEXT NOT NULL DEFAULT 'password',
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

-- -----------------------------------------------------------------------------
-- Sessions: opaque random tokens (base64url, 32 bytes), stored as a hash.
-- -----------------------------------------------------------------------------
-- We never store the raw session token. The cookie carries the raw token;
-- the DB carries SHA-256(token). That way a DB dump (or a SQL-injection
-- leak) doesn't hand an attacker usable credentials. The token is
-- generated server-side at login; rotation on privilege change (sign out,
-- password change) revokes the row.
CREATE TABLE IF NOT EXISTS sessions (
  id              TEXT PRIMARY KEY,           -- SHA-256 hex of the raw token
  user_id         TEXT NOT NULL,
  expires_at      INTEGER NOT NULL,           -- unix seconds
  created_at      INTEGER NOT NULL,
  -- A small string identifying the session's user agent / device class.
  -- Used purely for the "Active sessions" UI; never trusted for auth.
  user_agent_hint TEXT,
  last_seen_at    INTEGER
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

-- -----------------------------------------------------------------------------
-- OAuth identities: link a provider + provider-user-id to our user.
-- -----------------------------------------------------------------------------
-- (provider, provider_user_id) is unique — one Google account maps to at
-- most one of our users. ON CONFLICT we look up the existing user, so
-- the callback handler can be idempotent across retries.
--
-- We deliberately do NOT cascade-delete with users; orphan rows are
-- harmless and the alternative (CASCADE) would surprise operators
-- running point-in-time recovery.
CREATE TABLE IF NOT EXISTS oauth_identities (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  provider          TEXT NOT NULL,             -- 'google' (today; 'microsoft' later)
  provider_user_id  TEXT NOT NULL,             -- Google's `sub` claim; stable per user
  -- Raw profile snapshot at link time. Useful for re-hydrating the UI
  -- when the user has no other sessions, and for debugging "why does
  -- the user not match". Never logged in plaintext outside this column.
  profile_email     TEXT,
  profile_name      TEXT,
  profile_picture   TEXT,
  linked_at         INTEGER NOT NULL,
  UNIQUE(provider, provider_user_id)
);

CREATE INDEX IF NOT EXISTS idx_oauth_identities_user_id ON oauth_identities(user_id);

-- -----------------------------------------------------------------------------
-- Per-user data: tasks, notes, timer/settings, background, activity.
-- -----------------------------------------------------------------------------
-- One row per (user_id, kind). On write we replace the whole JSON blob
-- (idempotent, simple, no merge logic on the server). On read we return
-- it as-is. The webapp owns the schema inside the JSON; the server
-- just stores and forwards. The "kind" column is one of:
--   'tasks'      | zhuoton's task list
--   'notes'      | the notes panel
--   'timer'      | pomodoro timer + settings (focus/short/long mins etc)
--   'background' | the user's background image/gradient
--   'activity'   | session history, streaks, heatmap data
--   'settings'   | app-level settings (theme, defaults, etc.)
-- Adding a new kind is a server-fn change + a new entry in the
-- KIND_WHITELIST below; no migration needed.
CREATE TABLE IF NOT EXISTS user_data (
  user_id     TEXT NOT NULL,
  kind        TEXT NOT NULL,
  payload     TEXT NOT NULL,                  -- JSON; opaque to the server
  -- Schema version of the JSON payload. The webapp bumps this when it
  -- changes a payload's shape; the server uses it (a) for optimistic
  -- concurrency on push (last-write-wins by version) and (b) to log
  -- migration warnings when an old client writes against a newer
  -- schema. NULL = unknown (legacy rows).
  version     INTEGER,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, kind)
);

-- -----------------------------------------------------------------------------
-- Push tokens (optional, for future web-push notifications). Created
-- ahead of the feature so the auth code can return a push_token row id
-- in getCurrentUser without a migration. Empty for now; the column is
-- nullable so the user doesn't have to opt in.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS push_tokens (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  endpoint    TEXT NOT NULL,
  p256dh      TEXT NOT NULL,
  auth        TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  last_seen_at INTEGER,
  UNIQUE(endpoint)
);

CREATE INDEX IF NOT EXISTS idx_push_tokens_user_id ON push_tokens(user_id);

-- -----------------------------------------------------------------------------
-- Whitelist helper: the kind names that the sync RPCs will accept.
-- Enforced in code, but documented here so anyone reading the schema
-- can see the contract.
-- -----------------------------------------------------------------------------
-- valid_kinds: 'tasks', 'notes', 'timer', 'background', 'activity', 'settings'
-- (no SQL constant for that — it's enforced by the application layer
-- because D1 has no CHECK constraints that can reference a literal list
-- in a portable way.)
