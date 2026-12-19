-- 056_sync_uid_peer: a second identity for a row that both devices already had.
--
-- Live 19 Dec 2026 (supplier owing 5,283 on the phone, 4,503 on the computer): the same record was created
-- independently on the two devices, so the computer held it under ITS uid while the phone named it by the PHONE's
-- uid. The merge kept the local uid when it recognised the row (correct — the row is not rewritten), but it forgot
-- the uid the other device uses for it. From then on every document from the phone that points at that row by uid
-- (a supplier invoice, a payment, an allocation: `supplier_id` travels as `__refs.supplier_id`) named a row the
-- computer could not resolve, and it was parked as «مفيش مرجع» instead of landing in the totals.
--
-- This table remembers the peer's uid for a row this device already holds, so the same record is resolvable under
-- both names. Additive and local: never merged, never travelled, no row of any merged table is touched.
CREATE TABLE IF NOT EXISTS sync_uid_peer (
  tbl      TEXT    NOT NULL,
  uid      TEXT    NOT NULL,
  local_id INTEGER NOT NULL,
  at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tbl, uid)
);
CREATE INDEX IF NOT EXISTS ix_sync_uid_peer_local ON sync_uid_peer (tbl, local_id);
