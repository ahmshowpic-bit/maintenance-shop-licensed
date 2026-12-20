-- 022_sync_maps: what the merge needs to remember between runs. Additive, device-local, never merged itself.
--   id_map    the other device's row id -> the local row id it became (rows are renumbered when they arrive)
--   sync_row  the row's content as of the last successful apply, so "did this device change it since?" is answerable
CREATE TABLE id_map (
  tbl       TEXT    NOT NULL,
  remote_id INTEGER NOT NULL,
  local_id  INTEGER NOT NULL,
  at        TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tbl, remote_id)
) STRICT;
CREATE UNIQUE INDEX ux_id_map_local ON id_map(tbl, local_id);

CREATE TABLE sync_row (
  tbl        TEXT    NOT NULL,
  local_id   INTEGER NOT NULL,
  snapshot   TEXT    NOT NULL,
  synced_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tbl, local_id)
) STRICT;
