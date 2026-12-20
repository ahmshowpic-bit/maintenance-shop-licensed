-- 006_views: read-only helpers. Each view touches tables of ONE module only.

-- devices module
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
                    WHERE i.repair_id = r.id), 0)                                 AS parts_cost
  FROM repairs r
) t;

-- parties module
CREATE VIEW v_supplier_balances AS
SELECT s.id AS supplier_id,
       COALESCE(SUM(p.total_cost), 0)                AS total_purchases,
       COALESCE(SUM(p.paid_amount), 0)               AS total_paid,
       COALESCE(SUM(p.total_cost - p.paid_amount), 0) AS outstanding
FROM suppliers s
LEFT JOIN supplier_purchases p ON p.supplier_id = s.id AND p.deleted_at IS NULL
GROUP BY s.id;

-- inventory module
CREATE VIEW v_item_stock_status AS
SELECT i.id AS item_id, i.name, i.category_id, i.quantity, i.min_quantity,
       CASE WHEN i.quantity = 0 THEN 'out'
            WHEN i.quantity <= i.min_quantity THEN 'low'
            ELSE 'ok' END AS stock_status
FROM items i WHERE i.deleted_at IS NULL;
