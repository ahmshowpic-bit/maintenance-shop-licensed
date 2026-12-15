-- 039_sync_firestore: the queue replaces the files.
-- The journal (change_log) is published to Firestore one document per change, and the other device applies what it has not
-- seen yet. Nothing here replaces a table the Drive path uses: this is additive, so the old path still runs until the
-- cutover release removes it.
CREATE TABLE sync_cursor (
  /** the other device, as it names itself in the queue */
  peer        TEXT PRIMARY KEY,
  /** the last document applied, so a listener resumes instead of re-reading the whole queue */
  doc         TEXT    NOT NULL,
  at          TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

-- What this device has seen of the other one: its name, and when it last wrote something we read.
CREATE TABLE sync_remote (
  device       TEXT PRIMARY KEY,
  name         TEXT,
  last_seen_at TEXT
) STRICT;

-- How far this device has got in the other device's queue FOR EACH ROW. A cursor alone is not enough: if the cursor is lost
-- or the queue is re-read, an OLD version of a row must not come back as a question about a row that has moved on since.
-- One integer on the baseline we already keep, not a packet or an ack.
ALTER TABLE sync_row ADD COLUMN peer TEXT;
ALTER TABLE sync_row ADD COLUMN peer_seq INTEGER;
