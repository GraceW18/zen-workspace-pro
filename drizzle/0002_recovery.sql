CREATE TABLE IF NOT EXISTS password_resets (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT UNIQUE NOT NULL,
  expires_at INTEGER NOT NULL
);

-- Invalidate links on every password change, including signed-in changes.
CREATE TRIGGER IF NOT EXISTS invalidate_password_reset
AFTER UPDATE OF password_hash ON users
BEGIN
  DELETE FROM password_resets WHERE user_id = NEW.id;
  DELETE FROM sessions WHERE user_id = NEW.id;
END;
