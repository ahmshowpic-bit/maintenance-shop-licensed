-- 065_adopt_stage: an adoption stages its rows, and applies them all in one transaction at the end.
--
-- Until now each downloaded chunk was applied to the live tables as it arrived, so an interrupted adoption left the device
-- holding part of someone else's snapshot mixed into its own shop. The phone already stages its batch (sync_bootstrap_stage);
-- this is the same shape for the device that adopts, kept in its own table so a snapshot being published and a snapshot being
-- adopted can never share rows.
--
-- Additive: a new table only. Nothing existing is read, written or moved.

CREATE TABLE IF NOT EXISTS sync_adopt_stage (
  generation INTEGER NOT NULL,
  tbl        TEXT    NOT NULL,
  uid        TEXT    NOT NULL,
  row        TEXT    NOT NULL,
  PRIMARY KEY (generation, tbl, uid)
) STRICT;
