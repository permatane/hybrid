-- Serialize catalog mutations per verified personal Drive folder.
CREATE TABLE IF NOT EXISTS rivis_cloud_locks (
  folder_id TEXT PRIMARY KEY,
  lease_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
