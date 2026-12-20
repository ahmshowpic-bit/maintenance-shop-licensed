-- The complete wire document, frozen before first publish (121): a retry
-- after a lost response republishes byte-identical content instead of
-- recomputing parents/partial/changed and colliding with the accepted doc.
ALTER TABLE change_log ADD COLUMN wire_json TEXT;
ALTER TABLE change_log ADD COLUMN frozen_at TEXT;
