-- 036_sync_applied: how far into the other device's journal this device has already applied.
-- The other device leaves its packet in the folder until it has something new to send, so the same packet is read on
-- every exchange. Reading it again is not harmless: once this device's own change has been confirmed by the other side,
-- the baseline is that change, and an older row inside the same packet then looks like a change from the other device —
-- it was applied, and his own confirmed edit was undone. A packet whose throughSeq we have already applied carries
-- nothing new by definition (any new change of theirs advances that number), so it is not read a second time.
-- Additive: one column, no data touched. A device that has never applied a packet has NULL here and reads as before.
ALTER TABLE sync_peer ADD COLUMN applied_through INTEGER;
