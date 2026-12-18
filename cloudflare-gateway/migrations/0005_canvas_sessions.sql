-- Isolated Gemini Canvas sessions; no Google tokens or cookies are sent to Canvas.
CREATE TABLE IF NOT EXISTS rivis_canvas_sessions (
 relay_id TEXT PRIMARY KEY,
 claim_hash TEXT NOT NULL UNIQUE,
 finish_hash TEXT NOT NULL,
 origin TEXT NOT NULL,
 expires_at INTEGER NOT NULL,
 sealed_session TEXT,
 session_id TEXT,
 access_expires_at INTEGER,
 claimed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_canvas_expiry ON rivis_canvas_sessions(expires_at);
