-- 013_perf_indexes: covering indexes for the per-customer money totals (customers screen, smart alerts, dashboard debtors).
-- With them SQLite sums payments and repair totals from the index alone, without reading the wide table rows.
CREATE INDEX ix_rp_repair_amt      ON repair_payments(repair_id, amount) WHERE deleted_at IS NULL;
CREATE INDEX ix_repairs_cust_total ON repairs(customer_id, total)        WHERE deleted_at IS NULL;
