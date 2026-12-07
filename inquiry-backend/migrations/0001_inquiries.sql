CREATE TABLE IF NOT EXISTS inquiries (
  id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('homepage', 'architecture', 'corporate')),
  created_at INTEGER NOT NULL,
  payload TEXT NOT NULL,
  notification_status TEXT NOT NULL DEFAULT 'pending' CHECK (notification_status IN ('pending', 'sent', 'needs_attention')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  lease_until INTEGER NOT NULL DEFAULT 0,
  provider_id TEXT,
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS inquiries_notification_due ON inquiries(notification_status, next_attempt_at, lease_until);
CREATE TABLE IF NOT EXISTS rate_limits (
  client_hash TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  requests INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (client_hash, window_start)
);
