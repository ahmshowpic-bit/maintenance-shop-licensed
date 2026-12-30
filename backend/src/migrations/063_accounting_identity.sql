-- 062_accounting_identity: every accounting row carries one identity that cannot repeat, and the receiver refuses a repeat.
--
-- «إعادة إرسال صف ممكن تتحسب مدفوعة جديدة». A payment, a drawer movement and a stock movement each have a local number on
-- each device, so the same movement arriving twice under two numbers is counted twice and the totals drift apart.
--
-- The identity lives BESIDE the row, in its own table, rather than in a column on the ledger. The plan asked for a column;
-- a column cannot be filled here, because the ledger refuses every UPDATE by trigger (002/003/005) and filling one would
-- mean disabling that immutability for the duration of the migration. A side table gives the same guarantee — one identity
-- per row, unique per table, written by the database itself — without ever switching the ledger's own guard off, and it is
-- purely additive: no existing row is rewritten, no existing value is touched.
CREATE TABLE IF NOT EXISTS accounting_identity (
  tbl      TEXT    NOT NULL,
  local_id INTEGER NOT NULL,
  identity TEXT    NOT NULL,
  PRIMARY KEY (tbl, local_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS accounting_identity_unique ON accounting_identity (tbl, identity);

INSERT OR IGNORE INTO accounting_identity (tbl, local_id, identity)
  SELECT 'repair_payments', id, COALESCE((SELECT uid FROM sync_uid WHERE tbl = 'repair_payments' AND local_id = repair_payments.id), lower(hex(randomblob(16)))) FROM repair_payments;
INSERT OR IGNORE INTO accounting_identity (tbl, local_id, identity)
  SELECT 'supplier_payments', id, COALESCE((SELECT uid FROM sync_uid WHERE tbl = 'supplier_payments' AND local_id = supplier_payments.id), lower(hex(randomblob(16)))) FROM supplier_payments;
INSERT OR IGNORE INTO accounting_identity (tbl, local_id, identity)
  SELECT 'supplier_payment_allocations', id, COALESCE((SELECT uid FROM sync_uid WHERE tbl = 'supplier_payment_allocations' AND local_id = supplier_payment_allocations.id), lower(hex(randomblob(16)))) FROM supplier_payment_allocations;
INSERT OR IGNORE INTO accounting_identity (tbl, local_id, identity)
  SELECT 'stock_movements', id, COALESCE((SELECT uid FROM sync_uid WHERE tbl = 'stock_movements' AND local_id = stock_movements.id), lower(hex(randomblob(16)))) FROM stock_movements;
INSERT OR IGNORE INTO accounting_identity (tbl, local_id, identity)
  SELECT 'capital_transactions', id, COALESCE((SELECT uid FROM sync_uid WHERE tbl = 'capital_transactions' AND local_id = capital_transactions.id), lower(hex(randomblob(16)))) FROM capital_transactions;
INSERT OR IGNORE INTO accounting_identity (tbl, local_id, identity)
  SELECT 'profit_transactions', id, COALESCE((SELECT uid FROM sync_uid WHERE tbl = 'profit_transactions' AND local_id = profit_transactions.id), lower(hex(randomblob(16)))) FROM profit_transactions;

CREATE TRIGGER IF NOT EXISTS repair_payments_accounting_identity AFTER INSERT ON repair_payments
BEGIN
  INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES ('repair_payments', NEW.id, lower(hex(randomblob(16))));
  INSERT OR IGNORE INTO accounting_identity (tbl, local_id, identity)
    SELECT 'repair_payments', NEW.id, uid FROM sync_uid WHERE tbl = 'repair_payments' AND local_id = NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS supplier_payments_accounting_identity AFTER INSERT ON supplier_payments
BEGIN
  INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES ('supplier_payments', NEW.id, lower(hex(randomblob(16))));
  INSERT OR IGNORE INTO accounting_identity (tbl, local_id, identity)
    SELECT 'supplier_payments', NEW.id, uid FROM sync_uid WHERE tbl = 'supplier_payments' AND local_id = NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS supplier_payment_allocations_accounting_identity AFTER INSERT ON supplier_payment_allocations
BEGIN
  INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES ('supplier_payment_allocations', NEW.id, lower(hex(randomblob(16))));
  INSERT OR IGNORE INTO accounting_identity (tbl, local_id, identity)
    SELECT 'supplier_payment_allocations', NEW.id, uid FROM sync_uid WHERE tbl = 'supplier_payment_allocations' AND local_id = NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS stock_movements_accounting_identity AFTER INSERT ON stock_movements
BEGIN
  INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES ('stock_movements', NEW.id, lower(hex(randomblob(16))));
  INSERT OR IGNORE INTO accounting_identity (tbl, local_id, identity)
    SELECT 'stock_movements', NEW.id, uid FROM sync_uid WHERE tbl = 'stock_movements' AND local_id = NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS capital_transactions_accounting_identity AFTER INSERT ON capital_transactions
BEGIN
  INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES ('capital_transactions', NEW.id, lower(hex(randomblob(16))));
  INSERT OR IGNORE INTO accounting_identity (tbl, local_id, identity)
    SELECT 'capital_transactions', NEW.id, uid FROM sync_uid WHERE tbl = 'capital_transactions' AND local_id = NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS profit_transactions_accounting_identity AFTER INSERT ON profit_transactions
BEGIN
  INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES ('profit_transactions', NEW.id, lower(hex(randomblob(16))));
  INSERT OR IGNORE INTO accounting_identity (tbl, local_id, identity)
    SELECT 'profit_transactions', NEW.id, uid FROM sync_uid WHERE tbl = 'profit_transactions' AND local_id = NEW.id;
END;
