-- 030_sync_agreed: a row whose disagreement the owner already settled.
-- Choosing «احتفظ بقيمة الموبايل» keeps the local value, but the other device still holds its own version; without a mark
-- that travels with the row, the other device's next packet would quietly put its value back. The row is published once
-- with this mark, and the other side takes it as the agreed value instead of asking again.
-- `rejected` is the version he turned down, as it was stored: the other device may send exactly that again (it has not
-- heard the answer yet) and it is dropped quietly, but anything it changed afterwards is a new question, not a silent
-- skip. The mark is only about the version he actually answered.
CREATE TABLE sync_agreed (
  tbl      TEXT    NOT NULL,
  local_id INTEGER NOT NULL,
  rejected TEXT,
  at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tbl, local_id)
) STRICT;
