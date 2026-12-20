-- 032_sync_peer_reset: when the other device comes back as a different journal.
-- A restore or a reinstall keeps the rows but throws away the ids we had learned for them, so the next packet must carry
-- the rows they point at again instead of assuming the other side still has them. Marking the moment means nothing has
-- to be reset afterwards: a row counts as delivered again once it has been sent and acknowledged after this time.
ALTER TABLE sync_peer ADD COLUMN reset_at TEXT;
