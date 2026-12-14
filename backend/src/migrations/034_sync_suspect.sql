-- 034_sync_suspect: two payments that might be the same one, shown to the owner and nothing more.
-- His rule counts a payment once only on an EXACT match (repair, amount, time). The same note typed by hand on both
-- devices a few minutes apart is not an exact match, so both are counted — and that is a real risk of paying the shop
-- twice. This is information, not a decision: the card shows both times and he says whether they are one or two.
-- Nothing here ever changes a payment, a total or the book by itself.
CREATE TABLE sync_suspect (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  tbl          TEXT NOT NULL,
  /** the payment that was already here, and the one that just arrived */
  local_id     INTEGER NOT NULL,
  other_id     INTEGER NOT NULL,
  amount       INTEGER NOT NULL,
  a_at         TEXT NOT NULL,
  b_at         TEXT NOT NULL,
  dismissed_at TEXT
) STRICT;
CREATE UNIQUE INDEX ux_sync_suspect_pair ON sync_suspect(tbl, local_id, other_id);
