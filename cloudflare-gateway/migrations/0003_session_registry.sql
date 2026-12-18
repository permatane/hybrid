-- Additive migration; existing browser cookies must reauthenticate.
CREATE TABLE IF NOT EXISTS rivis_sessions (
  session_id TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rivis_sessions_email ON rivis_sessions(email);
CREATE INDEX IF NOT EXISTS idx_rivis_sessions_expiry ON rivis_sessions(expires_at);
CREATE TRIGGER IF NOT EXISTS rivis_sessions_user_disabled
AFTER UPDATE OF status ON rivis_users WHEN NEW.status <> OLD.status
BEGIN
  DELETE FROM rivis_sessions WHERE email=OLD.email;
END;
CREATE TRIGGER IF NOT EXISTS rivis_sessions_user_deleted
AFTER DELETE ON rivis_users
BEGIN
  DELETE FROM rivis_sessions WHERE email=OLD.email;
END;
