-- 029_sync_peer: which journal the other device was on when we last heard from it.
-- Ids are only meaningful inside one journal. When the other device is reinstalled or restored it comes back with a new
-- instance, and the translations we learned for its old ids must be forgotten, or a numeric id could name a different
-- row than it did before. Additive: one small table, never merged.
CREATE TABLE sync_peer (
  peer     TEXT PRIMARY KEY,
  instance TEXT NOT NULL,
  at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
