-- 037_sync_duplicate: the same repair, entered on both devices, shown to him and nothing more.
-- Each device numbers its own repairs from its own counter, and the exchange matches rows by a per-device identity, so
-- one repair created on both sides becomes two rows with two codes (DV-0009 and DV-0173 for the same جوزيف, x689, شاشة).
-- He asked to be told, not to have it merged behind his back: the banner names both codes and he decides.
-- One row per pair, and a pair he leaves is never asked about again.
CREATE TABLE sync_duplicate (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  tbl        TEXT NOT NULL,
  /** the two rows, always stored with a_id < b_id so one pair is one row */
  a_id       INTEGER NOT NULL,
  b_id       INTEGER NOT NULL,
  /** exact = customer, device, fault, day and total all match; close = customer, device and fault match */
  score      TEXT NOT NULL CHECK (score IN ('exact', 'close')),
  decided_at TEXT,
  decision   TEXT CHECK (decision IN ('left', 'merged'))
) STRICT;
CREATE UNIQUE INDEX ux_sync_duplicate_pair ON sync_duplicate(tbl, a_id, b_id);
CREATE INDEX ix_sync_duplicate_open ON sync_duplicate(id) WHERE decided_at IS NULL;
