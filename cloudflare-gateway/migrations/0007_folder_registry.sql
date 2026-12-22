-- Canonical Drive folder IDs per personal library root + structural path
-- (for example 2026-12-22, 2026-12-22/Card, 2026-12-22/Files/asset).
-- Gateway code falls back to deterministic oldest-folder lookup until this
-- migration is applied, so deployment and migration can be ordered safely.
CREATE TABLE IF NOT EXISTS rivis_folder_registry (
  root_folder_id TEXT NOT NULL,
  folder_path TEXT NOT NULL,
  folder_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (root_folder_id, folder_path)
);
