-- 057_delivery_undo: a delivery taken back on the other device is a real change, and it must be able to land here.
--
-- 004 froze delivered_at with a BEFORE UPDATE trigger that aborts on ANY change once the column is set. That also
-- blocked the one change that has to be allowed: clearing it, when the delivery was undone on the other device and the
-- change arrives as an ordinary event. The column stays frozen against being rewritten to a different time — a second
-- delivery time is never invented, and a restored snapshot still cannot move it — but it can be cleared by an undo.
DROP TRIGGER IF EXISTS trg_repairs_delivered_frozen;
CREATE TRIGGER trg_repairs_delivered_frozen BEFORE UPDATE OF delivered_at ON repairs
WHEN OLD.delivered_at IS NOT NULL AND NEW.delivered_at IS NOT NULL AND NEW.delivered_at IS NOT OLD.delivered_at
BEGIN SELECT RAISE(ABORT, 'delivered_at is immutable once set'); END;
