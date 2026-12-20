-- 038_sync_deferred: money that arrived for a repair that is still waiting on his answer.
-- A repair both devices changed comes back as a question and stays as it is here until he answers. Its payments, though,
-- are new rows with nothing to disagree about, so they used to land straight away: the phone then showed a repair with
-- «nothing left to pay» sitting in الصيانة, which reads as money that vanished. It never did, but it looked like it, and
-- that is enough. A payment whose repair is under a question now waits here, in the exact shape it arrived, and goes in
-- the moment he answers. Nothing is lost if he never answers: the row is in this table, and the question is on the card.
CREATE TABLE sync_deferred (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  tbl             TEXT NOT NULL,
  remote_id       INTEGER NOT NULL,
  /** the row it belongs to, as a local id: this device's copy of the repair */
  parent_tbl      TEXT NOT NULL,
  parent_local_id INTEGER NOT NULL,
  /** the row exactly as it arrived, before any id translation, so it can be applied later as if it had just come */
  row             TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX ux_sync_deferred_row ON sync_deferred(tbl, remote_id);
CREATE INDEX ix_sync_deferred_parent ON sync_deferred(parent_tbl, parent_local_id);
