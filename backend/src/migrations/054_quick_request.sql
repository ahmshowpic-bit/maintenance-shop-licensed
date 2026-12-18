-- 054_quick_request: idempotent «طياري» submit. Local only (never synced): the same
-- client request id returns the already-registered job on retry/double-submit.
CREATE TABLE IF NOT EXISTS quick_request (
  request_id TEXT PRIMARY KEY,
  repair_id  INTEGER NOT NULL REFERENCES repairs(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
