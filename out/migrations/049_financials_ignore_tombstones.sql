-- A removed part is not a cost, and a removed payment is not money.
--
-- repair_items gained `deleted_at` in 047: deleting a line became a tombstone instead of removing the row, so the exchange can
-- tell the other device that it was deleted. Two sums were written before that and kept counting the tombstones: the parts cost
-- in v_repair_financials, and the parts total the devices repository writes back to the repair. On a repair whose line was
-- removed, the cost stayed on the books: profit read low, remaining read high, and the same repair could be priced and paid
-- against a part it no longer has. This migration is the view with the filter the two sums were missing.
DROP VIEW IF EXISTS v_repair_financials;
CREATE VIEW v_repair_financials AS
SELECT t.*,
       t.total - t.paid_total                    AS remaining,
       t.total - t.parts_cost                    AS operation_profit,   -- after discount
       MIN(t.paid_total, t.parts_cost)           AS target_capital,     -- rule 1: first money returns capital
       MAX(t.paid_total - t.parts_cost, 0)       AS target_profit       -- rule 1: excess is profit
FROM (
  SELECT r.id AS repair_id, r.customer_id, r.status, r.total, r.deleted_at,
         COALESCE((SELECT SUM(p.amount) FROM repair_payments p
                    WHERE p.repair_id = r.id AND p.deleted_at IS NULL), 0)        AS paid_total,
         COALESCE((SELECT SUM(i.quantity * i.cost_at_time) FROM repair_items i
                    WHERE i.repair_id = r.id AND i.deleted_at IS NULL), 0)        AS parts_cost
  FROM repairs r
) t;
