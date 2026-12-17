-- A delete is a tombstone with a time, never a missing row.
--
-- Two synced tables still removed their rows outright: a part line taken off a repair, and an item's compatible models when
-- they are replaced. A row that disappears cannot be ordered against an edit — which is exactly how a device he deleted came
-- back: the other device still held a copy, published it, and there was nothing here to outrank it. With a tombstone the
-- merge can say which happened last, and an older copy can never resurrect anything.
ALTER TABLE repair_items            ADD COLUMN deleted_at TEXT;
ALTER TABLE repair_items            ADD COLUMN updated_at TEXT;
ALTER TABLE item_compatible_models  ADD COLUMN deleted_at TEXT;
ALTER TABLE item_compatible_models  ADD COLUMN updated_at TEXT;

-- The list reads the live rows only.
CREATE INDEX IF NOT EXISTS ix_repair_items_live ON repair_items(repair_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_icm_live ON item_compatible_models(item_id) WHERE deleted_at IS NULL;
