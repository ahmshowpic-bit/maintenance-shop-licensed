-- 033_sync_dropped: a payment the exchange recognised as the same one and did not count twice.
-- The shop must not be paid twice for one 200 EGP note, but a second real 200 EGP payment must never disappear either.
-- So the copy that was folded onto the existing payment is kept here, with its own columns, and he is told it was
-- dropped: one action puts it back as its own payment, recorded now, journaled like any payment he types.
CREATE TABLE sync_dropped (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  tbl         TEXT NOT NULL,
  remote_id   INTEGER NOT NULL,
  /** the payment it was folded onto: the one that stayed */
  local_id    INTEGER NOT NULL,
  /** the dropped copy as it arrived, in this device's ids, so it can be recorded again */
  row         TEXT NOT NULL,
  restored_id INTEGER,
  restored_at TEXT
) STRICT;
CREATE UNIQUE INDEX ux_sync_dropped_remote ON sync_dropped(tbl, remote_id);
