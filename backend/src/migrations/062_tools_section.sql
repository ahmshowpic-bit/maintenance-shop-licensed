-- 062_tools_section: الأدوات والمستلزمات beside the parts, and the return to the supplier.
--
-- items.kind says what a row is: 'part' (a piece sold in a repair, the only thing المخزون counts), 'tool' (equipment the shop
-- keeps) or 'consumable' (glue, tape, alcohol: bought in bulk and used up on devices). Stock, price and the movement ledger
-- work the same for all three; what changes is WHERE it is counted: only 'part' is stock value and shortages.
--
-- supplier_purchases.returned_qty is the part of the line already sent back to the supplier (kept by trigger, like paid_amount).
-- supplier_returns is the ledger of those returns: append-only, one row per return, tied to the invoice LINE it came from, so
-- a return can never be booked against a supplier the item was not bought from.

-- No category row is inserted here on purpose. A migration that writes a synced row journals it as if the owner had
-- typed it, and both devices run this migration, so each would create its own copy and the two copies would sync into
-- a duplicate pair. Tools and consumables are separated by items.kind instead (the section filters on kind), and
-- InventoryRepository.toolsCategoryId() already falls back to the shop's last category when no tools category exists.

ALTER TABLE items ADD COLUMN kind TEXT NOT NULL DEFAULT 'part'
  CHECK (kind IN ('part', 'tool', 'consumable'));
CREATE INDEX ix_items_kind ON items(kind, name_norm) WHERE deleted_at IS NULL;

ALTER TABLE supplier_purchases ADD COLUMN returned_qty INTEGER NOT NULL DEFAULT 0
  CHECK (returned_qty >= 0);

CREATE TABLE supplier_returns (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
  purchase_id INTEGER NOT NULL REFERENCES supplier_purchases(id) ON DELETE RESTRICT,
  item_id     INTEGER REFERENCES items(id) ON DELETE RESTRICT,
  item_name   TEXT NOT NULL,
  quantity    INTEGER NOT NULL CHECK (quantity > 0),
  unit_cost   INTEGER NOT NULL CHECK (unit_cost >= 0),
  total_cost  INTEGER NOT NULL CHECK (total_cost >= 0),
  reason      TEXT NOT NULL DEFAULT 'defective'
                CHECK (reason IN ('defective', 'wrong_item', 'supplier_agreement', 'other')),
  returned_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  note        TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at  TEXT,
  CHECK (total_cost = quantity * unit_cost)
) STRICT;
CREATE INDEX ix_sret_supplier ON supplier_returns(supplier_id, returned_at, id);
CREATE INDEX ix_sret_purchase ON supplier_returns(purchase_id);

-- A return can never exceed what is still left of its invoice line (bought − already returned).
CREATE TRIGGER trg_sret_guard BEFORE INSERT ON supplier_returns
WHEN NEW.quantity > (SELECT quantity - returned_qty FROM supplier_purchases WHERE id = NEW.purchase_id)
BEGIN SELECT RAISE(ABORT, 'RETURN_TOO_MUCH: quantity exceeds what is left on the invoice line'); END;

CREATE TRIGGER trg_sret_apply AFTER INSERT ON supplier_returns
BEGIN
  UPDATE supplier_purchases SET returned_qty = returned_qty + NEW.quantity WHERE id = NEW.purchase_id;
END;

CREATE TRIGGER trg_sret_no_update BEFORE UPDATE ON supplier_returns
BEGIN SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: supplier_returns'); END;
CREATE TRIGGER trg_sret_no_delete BEFORE DELETE ON supplier_returns
BEGIN SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: supplier_returns'); END;

-- sync identity (025) and the change journal (021) for the new table: a return travels to the other device like any ledger row.
INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) SELECT 'supplier_returns', id, lower(hex(randomblob(16))) FROM supplier_returns;
CREATE TRIGGER IF NOT EXISTS supplier_returns_sync_uid AFTER INSERT ON supplier_returns BEGIN
  INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES ('supplier_returns', NEW.id, lower(hex(randomblob(16))));
END;

CREATE TRIGGER trg_changelog_supplier_returns_ai AFTER INSERT ON supplier_returns WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('supplier_returns', new.id, 'insert', NULL); END;

CREATE TRIGGER trg_changelog_supplier_returns_au AFTER UPDATE ON supplier_returns WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('supplier_returns', new.id, 'update', NULL); END;
CREATE TRIGGER trg_changelog_supplier_returns_ad AFTER DELETE ON supplier_returns WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('supplier_returns', old.id, 'delete', NULL); END;

-- The supplier balance is now net of what went back: total_purchases = what is still ours to pay for, outstanding = that minus what was paid.
DROP VIEW v_supplier_balances;
CREATE VIEW v_supplier_balances AS
SELECT s.id AS supplier_id,
       COALESCE(SUM(p.total_cost - p.returned_qty * p.unit_cost), 0)                AS total_purchases,
       COALESCE(SUM(p.paid_amount), 0)                                            AS total_paid,
       COALESCE(SUM(p.total_cost - p.returned_qty * p.unit_cost - p.paid_amount), 0) AS outstanding
FROM suppliers s
LEFT JOIN supplier_purchases p ON p.supplier_id = s.id AND p.deleted_at IS NULL
GROUP BY s.id;
