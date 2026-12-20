-- 026_sync_instance: which database this journal belongs to.
-- Journal sequence numbers restart when a database is replaced (a fresh install, a reinstall), so an acknowledgement
-- from before that moment could mark brand-new changes as already delivered. Every packet carries this id, the other
-- device echoes it back in its ack, and an ack that names a different id is ignored. Additive: one nullable column.
ALTER TABLE sync_state ADD COLUMN instance TEXT;
UPDATE sync_state SET instance = lower(hex(randomblob(16))) WHERE instance IS NULL;
