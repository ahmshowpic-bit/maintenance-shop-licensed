-- 027_sync_notice: what the other device deleted, reported and never applied.
-- A delete is the owner's decision, not a column that travels: a packet may say "this repair was deleted on the other
-- device", and this device only tells him. Nothing about the row changes until he answers.
CREATE TABLE sync_notice (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  tbl         TEXT    NOT NULL,
  remote_id   INTEGER NOT NULL,
  local_id    INTEGER,
  kind        TEXT    NOT NULL CHECK (kind IN ('deleted-elsewhere')),
  at          TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  resolved_at TEXT,
  resolution  TEXT CHECK (resolution IS NULL OR resolution IN ('deleted-here', 'kept')),
  UNIQUE (tbl, remote_id, kind)
) STRICT;
CREATE INDEX ix_sync_notice_open ON sync_notice(kind) WHERE resolved_at IS NULL;
