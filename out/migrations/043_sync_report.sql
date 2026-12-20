-- 043_sync_report: a movement that lost is reported, not asked about.
-- His rule, in his words: the parts physically sit in one place. If a withdrawal of 100 meets a drawer holding 100, the device
-- that applied the change FIRST wins, and the second movement is returned when sync happens. So a losing movement is not a
-- question he answers — it is a report he reads: which movement, which quantity, which device it came from, and what the
-- balance was. It never silently changes the quantity, and it never blocks the queue.
CREATE TABLE sync_report (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  tbl       TEXT    NOT NULL,
  remote_id INTEGER NOT NULL,
  peer      TEXT,
  /** the sentence he reads */
  detail    TEXT    NOT NULL,
  at        TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  seen_at   TEXT,
  UNIQUE (tbl, remote_id)
) STRICT;
CREATE INDEX ix_sync_report_open ON sync_report(at) WHERE seen_at IS NULL;
