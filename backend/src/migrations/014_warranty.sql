-- 014_warranty: the owner gives a warranty (in days) on the whole repair (parts AND labor) when he marks the device ready.
-- 0 = no warranty. It starts on delivered_at (the day the customer actually takes the device), so it is computed on read, never stored as a date.
ALTER TABLE repairs ADD COLUMN warranty_days INTEGER NOT NULL DEFAULT 0 CHECK (warranty_days >= 0 AND warranty_days <= 3650);
