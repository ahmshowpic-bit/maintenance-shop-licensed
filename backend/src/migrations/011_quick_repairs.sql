-- 011_quick_repairs (008–010 stay reserved by docs/PLAN.md): «طياري» = a walk-in job (sold / fixed on the spot, delivered immediately).
-- Stored as a normal repair (same DV code, same payments and ledger rules) with a flag; converting it to a regular
-- repair just clears the flag, so nothing about stock or money is recorded twice.

ALTER TABLE repairs ADD COLUMN is_quick INTEGER NOT NULL DEFAULT 0 CHECK (is_quick IN (0, 1));
CREATE INDEX ix_repairs_quick ON repairs(received_at DESC) WHERE deleted_at IS NULL AND is_quick = 1;
