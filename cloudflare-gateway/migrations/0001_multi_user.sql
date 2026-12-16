-- RIVIS Multi-User identity and invitation registry
CREATE TABLE IF NOT EXISTS rivis_users (
 id TEXT PRIMARY KEY,
 email TEXT NOT NULL UNIQUE COLLATE NOCASE,
 display_name TEXT NOT NULL DEFAULT '',
 google_sub TEXT NOT NULL DEFAULT '',
 drive_folder_id TEXT NOT NULL DEFAULT '',
 legacy_migration_enabled INTEGER NOT NULL DEFAULT 0,
 role TEXT NOT NULL CHECK(role IN ('admin','user')),
 status TEXT NOT NULL CHECK(status IN ('active','disabled')),
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rivis_invitations (
 email TEXT PRIMARY KEY COLLATE NOCASE,
 role TEXT NOT NULL CHECK(role IN ('admin','user')),
 status TEXT NOT NULL CHECK(status IN ('pending','accepted','revoked')),
 invited_by TEXT NOT NULL,
 created_at TEXT NOT NULL,
 accepted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_rivis_users_status ON rivis_users(status, role);
CREATE INDEX IF NOT EXISTS idx_rivis_invites_status ON rivis_invitations(status, created_at);
