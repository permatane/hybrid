-- RIVIS Multi-User: admin-managed accounts, roles, and per-user Drive roots.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS rivis_users (
  email TEXT PRIMARY KEY COLLATE NOCASE,
  name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  drive_folder_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rivis_users_status ON rivis_users(status);

