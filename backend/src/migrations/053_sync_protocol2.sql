-- 053_sync_protocol2: the bookkeeping the fenced protocol needs (bootstrap + field-level merge).
--
-- Everything here is device-local sync state, never merged itself:
--   sync_applied_change  one row per change document this device has applied, written in the SAME transaction as the
--                        apply, so a re-delivery after a cut between save and ack is recognised and never applied twice.
--   sync_review          the clear log: a value that lost (same-field conflict, delete-vs-edit, ledger rewrite attempt)
--                        is kept here with both values and both authors. Nothing is silently lost, nothing blocks.
--   sync_field_state     provenance of the value each field currently holds: who wrote it, in which journal entry, and
--                        when Firestore accepted it. First-accepted wins a same-field conflict; the device clock is
--                        never consulted. accepted_at NULL = written here, not yet accepted by Firestore.
--   sync_bootstrap       this device's place in the pairing/bootstrap state machine (one row).
--   sync_bootstrap_stage the computer's staged snapshot: rows exactly as they were at the cutoff, so an edit made
--                        while chunks upload cannot leak into the snapshot.
--   sync_bootstrap_chunk chunks the phone has already applied, recorded in the same transaction as the chunk, so an
--                        interrupted transfer resumes without duplication.
-- change_log gains what publishing needs to remember: the document id, when Firestore accepted it (its createTime),
-- and the exact row/base that travelled, so the agreed baseline can advance when the other device acks.
-- item_compatible_models and shop_profile never got sync_uid backfill/triggers (040/046); every synced row must have
-- a stable uid for the manifest digests, so they get them now.

CREATE TABLE sync_applied_change (
  change_id TEXT PRIMARY KEY,
  peer      TEXT NOT NULL,
  instance  TEXT NOT NULL DEFAULT '',
  seq       INTEGER NOT NULL,
  at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE TABLE sync_review (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  tbl         TEXT NOT NULL,
  uid         TEXT,
  local_id    INTEGER,
  column_name TEXT,
  reason      TEXT NOT NULL,
  kept_value  TEXT,
  lost_value  TEXT,
  kept_author TEXT,
  lost_author TEXT,
  change_id   TEXT,
  seen_at     TEXT
) STRICT;
CREATE INDEX ix_sync_review_open ON sync_review(seen_at, id);

CREATE TABLE sync_field_state (
  tbl         TEXT NOT NULL,
  local_id    INTEGER NOT NULL,
  column_name TEXT NOT NULL,
  author      TEXT NOT NULL,
  seq         INTEGER NOT NULL DEFAULT 0,
  accepted_at TEXT,
  PRIMARY KEY (tbl, local_id, column_name)
) STRICT;

CREATE TABLE sync_bootstrap (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  -- unpaired | pairing | bootstrapping | verifying | verified | verify-failed | fenced
  state           TEXT NOT NULL DEFAULT 'unpaired',
  generation      INTEGER NOT NULL DEFAULT 0,
  shop_id         TEXT,
  device_uid      TEXT,
  peer_uid        TEXT,
  peer_instance   TEXT,
  cutoff_seq      INTEGER,
  manifest_digest TEXT,
  detail          TEXT,
  at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
INSERT INTO sync_bootstrap (id, state) VALUES (1, 'unpaired');

CREATE TABLE sync_bootstrap_stage (
  generation INTEGER NOT NULL,
  tbl        TEXT NOT NULL,
  uid        TEXT NOT NULL,
  row        TEXT NOT NULL,
  PRIMARY KEY (generation, tbl, uid)
) STRICT;

CREATE TABLE sync_bootstrap_chunk (
  generation INTEGER NOT NULL,
  chunk_id   TEXT NOT NULL,
  at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (generation, chunk_id)
) STRICT;

ALTER TABLE change_log ADD COLUMN doc_id TEXT;
ALTER TABLE change_log ADD COLUMN accepted_at TEXT;
ALTER TABLE change_log ADD COLUMN row_json TEXT;
ALTER TABLE change_log ADD COLUMN base_json TEXT;

INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) SELECT 'item_compatible_models', id, lower(hex(randomblob(16))) FROM item_compatible_models;
INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) SELECT 'shop_profile', id, lower(hex(randomblob(16))) FROM shop_profile;
CREATE TRIGGER IF NOT EXISTS item_compatible_models_sync_uid AFTER INSERT ON item_compatible_models BEGIN
  INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES ('item_compatible_models', NEW.id, lower(hex(randomblob(16))));
END;
CREATE TRIGGER IF NOT EXISTS shop_profile_sync_uid AFTER INSERT ON shop_profile BEGIN
  INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES ('shop_profile', NEW.id, lower(hex(randomblob(16))));
END;
