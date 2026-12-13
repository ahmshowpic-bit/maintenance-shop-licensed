-- 020_updated_by: which person last changed a row. The merge's conflict list shows who touched each side, so a row
-- has to carry its own author. Purely additive: one nullable column per EDITABLE table.
-- The ledger tables (stock_movements, capital_transactions, profit_transactions, repair_status_history,
-- supplier_payments, supplier_payment_allocations) are immutable by trigger and deliberately get nothing.
ALTER TABLE items             ADD COLUMN updated_by TEXT;
ALTER TABLE customers         ADD COLUMN updated_by TEXT;
ALTER TABLE suppliers         ADD COLUMN updated_by TEXT;
ALTER TABLE repairs           ADD COLUMN updated_by TEXT;
ALTER TABLE repair_items      ADD COLUMN updated_by TEXT;
ALTER TABLE repair_payments   ADD COLUMN updated_by TEXT;
ALTER TABLE technicians       ADD COLUMN updated_by TEXT;
