-- 040_icm_synced: which models an item fits travels between the devices.
-- It was the one table never journaled, on the reasoning that it only changes when an item or a model does. That is true of
-- WHEN it changes and false of WHAT he needs: a model the computer marked as fitting an item is shop knowledge, and a build
-- on the phone could not see it at all.
-- The table was WITHOUT ROWID with a composite key, and every part of the sync keys a row by `id`. So it gets one, keeping
-- the pair unique, and the three journal triggers the other shop tables have.
CREATE TABLE item_compatible_models_new (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id         INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  device_model_id INTEGER NOT NULL REFERENCES device_models(id) ON DELETE RESTRICT,
  UNIQUE (item_id, device_model_id)
) STRICT;
INSERT INTO item_compatible_models_new (item_id, device_model_id) SELECT item_id, device_model_id FROM item_compatible_models;
DROP TABLE item_compatible_models;
ALTER TABLE item_compatible_models_new RENAME TO item_compatible_models;
CREATE INDEX ix_icm_model ON item_compatible_models(device_model_id, item_id);

CREATE TRIGGER trg_changelog_icm_ai AFTER INSERT ON item_compatible_models WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('item_compatible_models', new.id, 'insert', null); END;
CREATE TRIGGER trg_changelog_icm_au AFTER UPDATE ON item_compatible_models WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('item_compatible_models', new.id, 'update', null); END;
CREATE TRIGGER trg_changelog_icm_ad AFTER DELETE ON item_compatible_models WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('item_compatible_models', old.id, 'delete', null); END;
