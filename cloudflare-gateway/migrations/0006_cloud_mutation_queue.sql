-- Bounded FIFO tickets serialize Cloud Gallery writes per personal Drive folder.
-- Queue rows contain no OAuth credentials or user-supplied file identifiers.
CREATE TABLE IF NOT EXISTS rivis_cloud_queue (
  queue_id INTEGER PRIMARY KEY AUTOINCREMENT,
  folder_id TEXT NOT NULL,
  ticket_id TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rivis_cloud_queue_folder_order ON rivis_cloud_queue(folder_id, queue_id);
CREATE INDEX IF NOT EXISTS idx_rivis_cloud_queue_expiry ON rivis_cloud_queue(expires_at);
