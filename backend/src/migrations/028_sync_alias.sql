-- 028_sync_alias: every remote id this device has ever seen for a row, including the second copy of one event.
-- id_map holds one row per local row (unique), which is right for the primary translation. When two remote copies of the
-- same event dedupe onto one local row, the second copy needs somewhere to be remembered, or a later row that points at
-- it cannot be translated. Additive: one new table, never merged.
CREATE TABLE sync_alias (
  tbl       TEXT    NOT NULL,
  remote_id INTEGER NOT NULL,
  local_id  INTEGER NOT NULL,
  at        TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tbl, remote_id)
) STRICT;
INSERT OR IGNORE INTO sync_alias (tbl, remote_id, local_id) SELECT tbl, remote_id, local_id FROM id_map;
