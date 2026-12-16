-- 042_sync_rejected: a row that cannot be applied is a named problem, not a stuck queue and not a silent drop.
-- The review's L5: one row the database refuses (a duplicate internal_code, a stock balance that would go negative, an
-- allocation whose amount was corrected) threw out of the apply, so the cursor never moved and every later change from that
-- device waited behind it. Now the row is caught, recorded here with the reason in his own words, and the queue moves on.
-- It stays retryable: answering it (or the cause going away) applies it, exactly like a question.
-- reason gains 'rejected'; peer says which device it came from; detail is the sentence the card shows.
CREATE TABLE sync_conflict_new (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  tbl         TEXT    NOT NULL,
  remote_id   INTEGER NOT NULL,
  local_id    INTEGER NOT NULL,
  reason      TEXT    NOT NULL CHECK (reason IN ('changed-here', 'missing-reference', 'rejected')),
  column_name TEXT,                                   -- which reference was missing, for missing-reference
  peer        TEXT,                                   -- which device the row came from, for rejected
  detail      TEXT,                                   -- why it could not be applied, in his words, for rejected
  local_row   TEXT,                                   -- this device's row, as JSON (null for a missing reference)
  remote_row  TEXT    NOT NULL,                       -- the other device's row with its ids already translated
  at          TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  resolved_at TEXT,
  resolution  TEXT CHECK (resolution IS NULL OR resolution IN ('local', 'remote', 'dropped')),
  UNIQUE (tbl, remote_id)
) STRICT;
INSERT INTO sync_conflict_new (id, tbl, remote_id, local_id, reason, column_name, local_row, remote_row, at, resolved_at, resolution)
  SELECT id, tbl, remote_id, local_id, reason, column_name, local_row, remote_row, at, resolved_at, resolution FROM sync_conflict;
DROP TABLE sync_conflict;
ALTER TABLE sync_conflict_new RENAME TO sync_conflict;
CREATE INDEX ix_sync_conflict_open ON sync_conflict(tbl) WHERE resolved_at IS NULL;
