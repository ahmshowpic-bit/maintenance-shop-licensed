-- 035_sync_recent: what ARRIVED here from the other device, newest last per row.
-- The change journal (021) only records what THIS device writes; rows that come from the other device are applied
-- with the journal paused, so without this table the settings screen could only ever say what left here, never what
-- came in. One row per table+row, replaced each time it arrives again: this is a "what moved lately" list, not an
-- audit trail.
CREATE TABLE sync_recent (
  tbl      TEXT NOT NULL,
  local_id INTEGER NOT NULL,
  op       TEXT NOT NULL CHECK (op IN ('insert', 'update')),
  at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tbl, local_id)
) STRICT;

CREATE INDEX ix_sync_recent_at ON sync_recent(at);
