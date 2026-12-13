-- 019_device_code_prefix: a repair now records WHICH PLATFORM wrote its device code: MB- on Android, PC- on Windows.
-- Purely additive. One NULL column; no table is rebuilt, no row is read or rewritten, and no existing code changes.
--   repairs recorded before this migration : code_prefix NULL -> they keep showing their DV- code, exactly as printed
--   repairs recorded after it              : code_prefix 'MB'/'PC' -> the app shows MB-0025 / PC-0025
-- The stored device_code keeps its DV- shape (the column's CHECK is untouched and stays valid); the prefix is the
-- only new fact, and the display form is derived from the two columns.
ALTER TABLE repairs ADD COLUMN code_prefix TEXT CHECK (code_prefix IS NULL OR code_prefix IN ('DV', 'MB', 'PC'));
