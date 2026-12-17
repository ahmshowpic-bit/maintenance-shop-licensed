-- «الصور على الموبايل» — how many intake photos this device has.
--
-- The photos themselves stay on the phone (his decision: no paid storage), so the computer cannot list them. What travels is
-- the COUNT, on the row that owns them, written by the device that has them whenever a photo is added or removed. It is not
-- computed from a file listing at read time, because the other device cannot see those files.
ALTER TABLE repairs ADD COLUMN photo_count INTEGER NOT NULL DEFAULT 0 CHECK (photo_count >= 0);

-- the photos that already exist on this device, so the number is right the first time it travels
UPDATE repairs SET photo_count = (SELECT COUNT(*) FROM repair_photos p WHERE p.repair_id = repairs.id);
