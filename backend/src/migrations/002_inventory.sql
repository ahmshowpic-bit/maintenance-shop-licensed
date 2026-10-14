-- 002_inventory: items, item_compatible_models, stock_movements (append-only ledger)

CREATE TABLE items (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  name           TEXT NOT NULL CHECK (length(trim(name)) > 0),
  name_norm      TEXT NOT NULL,                          -- for ranking in search
  category_id    INTEGER NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
  brand          TEXT,
  internal_code  TEXT,
  quantity       INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),   -- derived from stock_movements by trigger; never written by app
  min_quantity   INTEGER NOT NULL DEFAULT 1 CHECK (min_quantity >= 0),
  purchase_price INTEGER NOT NULL DEFAULT 0 CHECK (purchase_price >= 0),  -- piastres
  sell_price     INTEGER NOT NULL DEFAULT 0 CHECK (sell_price >= 0),      -- piastres
  condition      TEXT NOT NULL DEFAULT 'new' CHECK (condition IN ('new','refurbished','used')),
  origin         TEXT CHECK (origin IS NULL OR origin IN ('original','commercial')),
  screen_type    TEXT,
  has_frame      INTEGER CHECK (has_frame IS NULL OR has_frame IN (0,1)),
  notes          TEXT,
  search_text    TEXT NOT NULL DEFAULT '',
  usage_count    INTEGER NOT NULL DEFAULT 0 CHECK (usage_count >= 0),  -- for "most used" ranking
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at     TEXT
) STRICT;

CREATE UNIQUE INDEX ux_items_internal_code ON items(internal_code)
  WHERE internal_code IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX ix_items_category   ON items(category_id)                WHERE deleted_at IS NULL;
CREATE INDEX ix_items_stock      ON items(quantity, min_quantity)     WHERE deleted_at IS NULL;
CREATE INDEX ix_items_usage      ON items(usage_count DESC, name_norm) WHERE deleted_at IS NULL;
CREATE INDEX ix_items_name_norm  ON items(name_norm)                  WHERE deleted_at IS NULL;
CREATE INDEX ix_items_brand      ON items(brand)                      WHERE deleted_at IS NULL AND brand IS NOT NULL;

CREATE TABLE item_compatible_models (
  item_id         INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  device_model_id INTEGER NOT NULL REFERENCES device_models(id) ON DELETE RESTRICT,
  PRIMARY KEY (item_id, device_model_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX ix_icm_model ON item_compatible_models(device_model_id, item_id);

CREATE TABLE stock_movements (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id       INTEGER NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  change_qty    INTEGER NOT NULL CHECK (change_qty <> 0),
  reason        TEXT NOT NULL CHECK (reason IN
                  ('opening_balance','purchase_receipt','repair_usage','repair_return','adjustment')),
  price_at_time INTEGER CHECK (price_at_time IS NULL OR price_at_time >= 0),
  ref_type      TEXT CHECK (ref_type IS NULL OR ref_type IN ('repair','supplier_purchase','manual')),
  ref_id        INTEGER,
  note          TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK ((ref_type IS NULL) = (ref_id IS NULL))
) STRICT;
CREATE INDEX ix_sm_item ON stock_movements(item_id, created_at);
CREATE INDEX ix_sm_ref  ON stock_movements(ref_type, ref_id);

-- items.quantity is a cached balance of the ledger. The CHECK (quantity >= 0)
-- on items makes over-withdrawal abort the surrounding transaction.
CREATE TRIGGER trg_sm_apply AFTER INSERT ON stock_movements
BEGIN
  UPDATE items SET quantity = quantity + NEW.change_qty,
                   updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
   WHERE id = NEW.item_id;
END;

CREATE TRIGGER trg_sm_usage AFTER INSERT ON stock_movements
WHEN NEW.reason = 'repair_usage'
BEGIN
  UPDATE items SET usage_count = usage_count + 1 WHERE id = NEW.item_id;
END;

CREATE TRIGGER trg_sm_no_update BEFORE UPDATE ON stock_movements
BEGIN SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: stock_movements'); END;
CREATE TRIGGER trg_sm_no_delete BEFORE DELETE ON stock_movements
BEGIN SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: stock_movements'); END;
