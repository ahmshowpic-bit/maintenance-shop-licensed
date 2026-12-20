-- 005_treasury: capital_transactions, profit_transactions (append-only ledgers)
-- Balance = SUM(amount). Corrections are new rows, never edits.

CREATE TABLE capital_transactions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  amount     INTEGER NOT NULL CHECK (amount <> 0),            -- piastres, signed
  kind       TEXT NOT NULL CHECK (kind IN
               ('deposit','withdraw','adjustment','stock_purchase','supplier_payment',
                'repair_collection','repair_adjustment','repair_reversal','profit_transfer')),
  note       TEXT,
  ref_type   TEXT CHECK (ref_type IS NULL OR ref_type IN
               ('repair','supplier_payment','stock_movement','profit_transaction')),
  ref_id     INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK ((ref_type IS NULL) = (ref_id IS NULL)),
  CHECK (kind NOT IN ('deposit','repair_collection','profit_transfer') OR amount > 0),
  CHECK (kind NOT IN ('withdraw','stock_purchase','supplier_payment') OR amount < 0)
) STRICT;
CREATE INDEX ix_ct_ref     ON capital_transactions(ref_type, ref_id);
CREATE INDEX ix_ct_created ON capital_transactions(created_at);

CREATE TABLE profit_transactions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  amount     INTEGER NOT NULL CHECK (amount <> 0),
  kind       TEXT NOT NULL CHECK (kind IN
               ('repair_collection','repair_adjustment','repair_reversal',
                'withdraw','transfer_to_capital','adjustment')),
  note       TEXT,
  ref_type   TEXT CHECK (ref_type IS NULL OR ref_type IN ('repair','capital_transaction')),
  ref_id     INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK ((ref_type IS NULL) = (ref_id IS NULL)),
  CHECK (kind <> 'repair_collection' OR amount > 0),
  CHECK (kind NOT IN ('withdraw','transfer_to_capital') OR amount < 0)
) STRICT;
CREATE INDEX ix_pt_ref     ON profit_transactions(ref_type, ref_id);
CREATE INDEX ix_pt_created ON profit_transactions(created_at);

-- Rule 6: profit can never be withdrawn/transferred beyond its balance.
CREATE TRIGGER trg_pt_no_overdraw BEFORE INSERT ON profit_transactions
WHEN NEW.kind IN ('withdraw','transfer_to_capital')
 AND (SELECT COALESCE(SUM(amount),0) FROM profit_transactions) + NEW.amount < 0
BEGIN SELECT RAISE(ABORT, 'PROFIT_OVERDRAW: amount exceeds profit balance'); END;

CREATE TRIGGER trg_ct_no_update BEFORE UPDATE ON capital_transactions
BEGIN SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: capital_transactions'); END;
CREATE TRIGGER trg_ct_no_delete BEFORE DELETE ON capital_transactions
BEGIN SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: capital_transactions'); END;
CREATE TRIGGER trg_pt_no_update BEFORE UPDATE ON profit_transactions
BEGIN SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: profit_transactions'); END;
CREATE TRIGGER trg_pt_no_delete BEFORE DELETE ON profit_transactions
BEGIN SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: profit_transactions'); END;
