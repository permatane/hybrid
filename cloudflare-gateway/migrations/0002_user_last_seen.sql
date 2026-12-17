-- RIVIS lightweight user presence: one last-seen timestamp per account.
ALTER TABLE rivis_users ADD COLUMN last_seen_at TEXT;
CREATE INDEX IF NOT EXISTS idx_rivis_users_last_seen ON rivis_users(last_seen_at);
