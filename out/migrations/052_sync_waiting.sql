-- 052_sync_waiting: a row whose reference is not here yet waits, and does not become a question.
--
-- A money row points at a repair by an id. When the repair itself has not arrived — the other device already had it, or the
-- packet was cut before it — the row cannot be applied and cannot be compared against anything, so it used to be filed as
-- «مفيش مرجع»: a question with an empty side, asking him to choose between nothing and the real value. Fifteen of them sat
-- on his computer, and half a ledger applied on his phone.
--
-- Such a row now waits here in the exact shape it arrived, and it is replayed on every exchange until the row it points at
-- is here. Then it applies once, through the ordinary merge, and the entry disappears by itself. Nothing to answer, nothing
-- dropped: the card shows «حاجة مستنية» while it waits.
CREATE TABLE sync_waiting (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  tbl         TEXT NOT NULL,
  remote_id   INTEGER NOT NULL,
  column_name TEXT,
  peer        TEXT,
  tries       INTEGER NOT NULL DEFAULT 1,
  row         TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX ux_sync_waiting_row ON sync_waiting(tbl, remote_id);
