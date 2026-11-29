-- 018_repair_photos: optional device photos taken when a device is received (Android).
-- Only this small index lives in the database (and in backups). The picture files stay on the phone, compressed, and are NOT
-- part of a backup: after a restore the rows are still here but the files are gone, and the screen says «الصورة غير متاحة».
-- No foreign key on purpose: a missing / deleted repair must never block anything; the cleanup sweeps such rows.
CREATE TABLE repair_photos (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  repair_id  INTEGER NOT NULL,
  file_name  TEXT    NOT NULL UNIQUE,
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX ix_repair_photos_repair ON repair_photos(repair_id);
