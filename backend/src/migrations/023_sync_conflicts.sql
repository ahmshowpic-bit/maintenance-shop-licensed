-- 023_sync_conflicts: a row that changed on BOTH devices is held aside here instead of being decided for the owner.
-- Nothing about the live row changes until he picks a side; the same conflict never appears twice (one row per
-- table + remote row), and a resolved one keeps its decision as a record.
CREATE TABLE sync_conflict (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  tbl         TEXT    NOT NULL,
  remote_id   INTEGER NOT NULL,
  local_id    INTEGER NOT NULL,
  reason      TEXT    NOT NULL CHECK (reason IN ('changed-here', 'missing-reference')),
  column_name TEXT,                                   -- which reference was missing, for missing-reference
  local_row   TEXT,                                   -- this device's row, as JSON (null for a missing reference)
  remote_row  TEXT    NOT NULL,                       -- the other device's row with its ids already translated
  at          TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  resolved_at TEXT,
  resolution  TEXT CHECK (resolution IS NULL OR resolution IN ('local', 'remote', 'dropped')),
  UNIQUE (tbl, remote_id)
) STRICT;
CREATE INDEX ix_sync_conflict_open ON sync_conflict(tbl) WHERE resolved_at IS NULL;
