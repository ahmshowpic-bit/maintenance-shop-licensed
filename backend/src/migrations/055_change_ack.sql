-- 055_change_ack: a change is pending until the peer acknowledges applying it,
-- not merely until Firestore accepts it. Reconcile must never overtake it.
ALTER TABLE change_log ADD COLUMN acked_at TEXT;
UPDATE change_log SET acked_at = sent_at
 WHERE sent_at IS NOT NULL AND seq <= COALESCE((
   SELECT MAX(CAST(value AS INTEGER)) FROM settings WHERE key LIKE 'sync_ack_seen:%'), 0);
CREATE INDEX ix_change_log_unacked ON change_log(seq) WHERE acked_at IS NULL AND superseded_at IS NULL;
