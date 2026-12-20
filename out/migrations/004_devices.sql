-- 004_devices: repairs, repair_items, repair_payments, repair_status_history

CREATE TABLE repairs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  repair_number INTEGER NOT NULL UNIQUE,
  device_code   TEXT NOT NULL UNIQUE CHECK (device_code GLOB 'DV-[0-9][0-9][0-9][0-9]*'),
  customer_id   INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  device_type   TEXT NOT NULL DEFAULT 'موبايل',
  device_model  TEXT,
  problem       TEXT,
  parts_total   INTEGER NOT NULL DEFAULT 0 CHECK (parts_total >= 0),   -- sum(price_at_time*qty): what the customer is charged for parts
  labor_cost    INTEGER NOT NULL DEFAULT 0 CHECK (labor_cost >= 0),
  discount      INTEGER NOT NULL DEFAULT 0 CHECK (discount >= 0),
  total         INTEGER NOT NULL CHECK (total >= 0),                   -- final price
  status        TEXT NOT NULL DEFAULT 'in_repair' CHECK (status IN ('in_repair','ready','delivered')),
  received_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  delivered_at  TEXT,
  notes         TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at    TEXT,
  CHECK (total = parts_total + labor_cost - discount)
) STRICT;
CREATE INDEX ix_repairs_status   ON repairs(status, received_at DESC)   WHERE deleted_at IS NULL;
CREATE INDEX ix_repairs_customer ON repairs(customer_id, received_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX ix_repairs_received ON repairs(received_at DESC)           WHERE deleted_at IS NULL;

-- delivered_at is set automatically on the FIRST transition to 'delivered' and then frozen.
CREATE TRIGGER trg_repairs_delivered_upd AFTER UPDATE OF status ON repairs
WHEN NEW.status = 'delivered' AND NEW.delivered_at IS NULL
BEGIN
  UPDATE repairs SET delivered_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = NEW.id;
END;
CREATE TRIGGER trg_repairs_delivered_ins AFTER INSERT ON repairs
WHEN NEW.status = 'delivered' AND NEW.delivered_at IS NULL
BEGIN
  UPDATE repairs SET delivered_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = NEW.id;
END;
CREATE TRIGGER trg_repairs_delivered_frozen BEFORE UPDATE OF delivered_at ON repairs
WHEN OLD.delivered_at IS NOT NULL AND NEW.delivered_at IS NOT OLD.delivered_at
BEGIN SELECT RAISE(ABORT, 'delivered_at is immutable once set'); END;

CREATE TABLE repair_items (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  repair_id     INTEGER NOT NULL REFERENCES repairs(id) ON DELETE RESTRICT,
  item_id       INTEGER NOT NULL REFERENCES items(id)   ON DELETE RESTRICT,
  item_name     TEXT NOT NULL,                                   -- snapshot
  quantity      INTEGER NOT NULL CHECK (quantity > 0),
  price_at_time INTEGER NOT NULL CHECK (price_at_time >= 0),     -- sell price charged
  cost_at_time  INTEGER NOT NULL CHECK (cost_at_time  >= 0),     -- wholesale cost at that moment
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX ix_ri_repair ON repair_items(repair_id);
CREATE INDEX ix_ri_item   ON repair_items(item_id);

CREATE TABLE repair_payments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  repair_id  INTEGER NOT NULL REFERENCES repairs(id) ON DELETE RESTRICT,
  amount     INTEGER NOT NULL CHECK (amount > 0),
  paid_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  note       TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
) STRICT;
CREATE INDEX ix_rp_repair ON repair_payments(repair_id) WHERE deleted_at IS NULL;

CREATE TABLE repair_status_history (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  repair_id   INTEGER NOT NULL REFERENCES repairs(id) ON DELETE RESTRICT,
  from_status TEXT CHECK (from_status IS NULL OR from_status IN ('in_repair','ready','delivered')),
  to_status   TEXT NOT NULL CHECK (to_status IN ('in_repair','ready','delivered')),
  note        TEXT,
  changed_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX ix_rsh_repair ON repair_status_history(repair_id, id);

CREATE TRIGGER trg_rsh_no_update BEFORE UPDATE ON repair_status_history
BEGIN SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: repair_status_history'); END;
CREATE TRIGGER trg_rsh_no_delete BEFORE DELETE ON repair_status_history
BEGIN SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: repair_status_history'); END;
