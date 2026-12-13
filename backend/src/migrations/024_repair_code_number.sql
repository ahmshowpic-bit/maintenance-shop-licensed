-- 024_repair_code_number: the number the recording device put on the sticker, kept apart from the storage value.
-- repairs.device_code and repairs.repair_number are UNIQUE and each device counts from 1, so the same value exists on
-- both devices. When such a row arrives, it keeps its DISPLAY code (prefix + this number) and takes a fresh storage
-- value from this device's counters, which nobody ever sees. Additive: one nullable column.
ALTER TABLE repairs ADD COLUMN code_number INTEGER;
