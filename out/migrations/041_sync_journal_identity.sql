-- 041_sync_journal_identity: the queue knows WHICH journal a change came from.
-- Sequence numbers restart whenever the database is replaced: a fresh install, or a restore. The queue named a document
-- <device>_<seq> and kept one cursor per peer, so a new journal writing seq 1, 2, 3 sat BELOW the peer's cursor and was
-- never read — while the card showed sync working. Migration 026 already gives every database an instance id; the queue
-- carries it, and the cursor is per (peer, instance), so a new journal is read from its own start.
-- The old cursor was a document name and said nothing about which journal it belonged to, so it cannot be carried: the
-- first run after this migration re-reads each peer's queue once. That is safe — the merge compares content and an
-- unchanged row is counted, never filed as a question.
CREATE TABLE sync_cursor_new (
  /** the other device, as it names itself in the queue */
  peer     TEXT    NOT NULL,
  /** which of that device's journals this position belongs to (sync_state.instance of the publisher) */
  instance TEXT    NOT NULL,
  /** the last journal entry applied from that journal */
  seq      INTEGER NOT NULL DEFAULT 0,
  at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (peer, instance)
) STRICT;
DROP TABLE sync_cursor;
ALTER TABLE sync_cursor_new RENAME TO sync_cursor;

-- How far this device has got in the other device's queue FOR EACH ROW, and from which journal. The journal is part of the
-- key: a restored database writes seq 1 again, and a row already seen at seq 40 from the old journal must not swallow it.
ALTER TABLE sync_row ADD COLUMN peer_instance TEXT;
