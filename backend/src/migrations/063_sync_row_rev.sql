-- 063_sync_row_rev: the revision this device last applied for a row, so a re-send is judged by its order.
--
-- «إعادة الإرسال آمنة بالتصميم»: yesterday a row was re-sent, arrived, changed nothing and came back on the next pass for
-- six hours. The receiver had no memory of what it had already applied for that row, so it could not tell a duplicate from
-- a genuine new change from a stale one. This table is that memory: one row per (table, uid) holding the revision of the
-- change last applied — the moment Firestore accepted it (its own server stamp, so the order is total across devices), the
-- change's sequence on the device that made it, and that device.
--
-- Additive only: no existing table is touched, no existing row is rewritten. A device that has never applied a change for
-- a row has no entry, and anything incoming is newer than nothing.

CREATE TABLE sync_row_rev (
  tbl    TEXT NOT NULL,
  uid    TEXT NOT NULL,
  at     TEXT NOT NULL,
  seq    INTEGER NOT NULL,
  device TEXT NOT NULL,
  PRIMARY KEY (tbl, uid)
) STRICT;
