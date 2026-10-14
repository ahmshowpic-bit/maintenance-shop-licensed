-- 003_parties: customers, suppliers, supplier_purchases, supplier_payments(+allocations)

CREATE TABLE customers (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL CHECK (length(trim(name)) > 0),
  phone      TEXT,
  notes      TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
) STRICT;
CREATE INDEX ix_customers_phone ON customers(phone) WHERE deleted_at IS NULL AND phone IS NOT NULL;
CREATE INDEX ix_customers_name  ON customers(name)  WHERE deleted_at IS NULL;

CREATE TABLE suppliers (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL CHECK (length(trim(name)) > 0),
  phone      TEXT,
  notes      TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
) STRICT;
CREATE INDEX ix_suppliers_name ON suppliers(name) WHERE deleted_at IS NULL;

-- One row = one invoice line (as in the old program).
CREATE TABLE supplier_purchases (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  supplier_id  INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
  item_id      INTEGER REFERENCES items(id) ON DELETE RESTRICT,
  item_name    TEXT NOT NULL,
  quantity     INTEGER NOT NULL CHECK (quantity > 0),
  unit_cost    INTEGER NOT NULL CHECK (unit_cost >= 0),
  total_cost   INTEGER NOT NULL CHECK (total_cost >= 0),
  paid_amount  INTEGER NOT NULL DEFAULT 0,        -- cached: SUM(allocations); maintained by trigger
  purchased_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  note         TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at   TEXT,
  CHECK (total_cost = quantity * unit_cost),
  CHECK (paid_amount BETWEEN 0 AND total_cost)
) STRICT;
CREATE INDEX ix_sp_supplier ON supplier_purchases(supplier_id, purchased_at, id) WHERE deleted_at IS NULL;
CREATE INDEX ix_sp_open     ON supplier_purchases(supplier_id, purchased_at, id)
  WHERE deleted_at IS NULL AND paid_amount < total_cost;           -- oldest-unpaid-first allocation

CREATE TABLE supplier_payments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
  amount      INTEGER NOT NULL CHECK (amount > 0),
  paid_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  note        TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX ix_spay_supplier ON supplier_payments(supplier_id, paid_at, id);

CREATE TABLE supplier_payment_allocations (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  payment_id  INTEGER NOT NULL REFERENCES supplier_payments(id)  ON DELETE RESTRICT,
  purchase_id INTEGER NOT NULL REFERENCES supplier_purchases(id) ON DELETE RESTRICT,
  amount      INTEGER NOT NULL CHECK (amount > 0),
  UNIQUE (payment_id, purchase_id)
) STRICT;
CREATE INDEX ix_spa_purchase ON supplier_payment_allocations(purchase_id);

-- paid_amount CHECK (<= total_cost) aborts any over-allocation.
CREATE TRIGGER trg_spa_apply AFTER INSERT ON supplier_payment_allocations
BEGIN
  UPDATE supplier_purchases SET paid_amount = paid_amount + NEW.amount WHERE id = NEW.purchase_id;
END;

CREATE TRIGGER trg_spay_no_update BEFORE UPDATE ON supplier_payments
BEGIN SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: supplier_payments'); END;
CREATE TRIGGER trg_spay_no_delete BEFORE DELETE ON supplier_payments
BEGIN SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: supplier_payments'); END;
CREATE TRIGGER trg_spa_no_update BEFORE UPDATE ON supplier_payment_allocations
BEGIN SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: supplier_payment_allocations'); END;
CREATE TRIGGER trg_spa_no_delete BEFORE DELETE ON supplier_payment_allocations
BEGIN SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: supplier_payment_allocations'); END;
