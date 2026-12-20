-- 045_dup_scan_index: the duplicate scan stops running on every read of the list.
-- The scan grouped live repairs by (customer, device model, problem) with the values normalised in JS, so an index cannot serve
-- that key — the normalisation has to exist as a stored value first. What this migration does is make the scan itself cheap
-- enough to run ONCE PER EXCHANGE instead of once per card poll, and indexes the columns it reads to get there.
CREATE INDEX IF NOT EXISTS ix_repairs_dup_scan ON repairs(customer_id, device_model) WHERE deleted_at IS NULL;
