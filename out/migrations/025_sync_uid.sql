-- 025_sync_uid: one identity per row that survives travelling between the devices.
-- Row ids are per device (the merge gives every incoming row a new one), so an id cannot say "this is the same row as
-- before" when it comes back the other way. A uid does. It lives beside the table instead of inside it: no table is
-- rebuilt, every row gets one automatically (backfill + trigger), and the ledger's immutability triggers are untouched.
CREATE TABLE IF NOT EXISTS sync_uid (
  tbl      TEXT    NOT NULL,
  local_id INTEGER NOT NULL,
  uid      TEXT    NOT NULL,
  PRIMARY KEY (tbl, local_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS sync_uid_by_uid ON sync_uid (tbl, uid);

INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) SELECT 'categories', id, lower(hex(randomblob(16))) FROM categories;
INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) SELECT 'device_models', id, lower(hex(randomblob(16))) FROM device_models;
INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) SELECT 'items', id, lower(hex(randomblob(16))) FROM items;
INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) SELECT 'customers', id, lower(hex(randomblob(16))) FROM customers;
INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) SELECT 'suppliers', id, lower(hex(randomblob(16))) FROM suppliers;
INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) SELECT 'technicians', id, lower(hex(randomblob(16))) FROM technicians;
INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) SELECT 'repairs', id, lower(hex(randomblob(16))) FROM repairs;
INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) SELECT 'repair_items', id, lower(hex(randomblob(16))) FROM repair_items;
INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) SELECT 'repair_payments', id, lower(hex(randomblob(16))) FROM repair_payments;
INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) SELECT 'repair_status_history', id, lower(hex(randomblob(16))) FROM repair_status_history;
INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) SELECT 'supplier_purchases', id, lower(hex(randomblob(16))) FROM supplier_purchases;
INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) SELECT 'supplier_payments', id, lower(hex(randomblob(16))) FROM supplier_payments;
INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) SELECT 'supplier_payment_allocations', id, lower(hex(randomblob(16))) FROM supplier_payment_allocations;
INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) SELECT 'stock_movements', id, lower(hex(randomblob(16))) FROM stock_movements;
INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) SELECT 'capital_transactions', id, lower(hex(randomblob(16))) FROM capital_transactions;
INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) SELECT 'profit_transactions', id, lower(hex(randomblob(16))) FROM profit_transactions;
CREATE TRIGGER IF NOT EXISTS categories_sync_uid AFTER INSERT ON categories BEGIN
  INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES ('categories', NEW.id, lower(hex(randomblob(16))));
END;
CREATE TRIGGER IF NOT EXISTS device_models_sync_uid AFTER INSERT ON device_models BEGIN
  INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES ('device_models', NEW.id, lower(hex(randomblob(16))));
END;
CREATE TRIGGER IF NOT EXISTS items_sync_uid AFTER INSERT ON items BEGIN
  INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES ('items', NEW.id, lower(hex(randomblob(16))));
END;
CREATE TRIGGER IF NOT EXISTS customers_sync_uid AFTER INSERT ON customers BEGIN
  INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES ('customers', NEW.id, lower(hex(randomblob(16))));
END;
CREATE TRIGGER IF NOT EXISTS suppliers_sync_uid AFTER INSERT ON suppliers BEGIN
  INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES ('suppliers', NEW.id, lower(hex(randomblob(16))));
END;
CREATE TRIGGER IF NOT EXISTS technicians_sync_uid AFTER INSERT ON technicians BEGIN
  INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES ('technicians', NEW.id, lower(hex(randomblob(16))));
END;
CREATE TRIGGER IF NOT EXISTS repairs_sync_uid AFTER INSERT ON repairs BEGIN
  INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES ('repairs', NEW.id, lower(hex(randomblob(16))));
END;
CREATE TRIGGER IF NOT EXISTS repair_items_sync_uid AFTER INSERT ON repair_items BEGIN
  INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES ('repair_items', NEW.id, lower(hex(randomblob(16))));
END;
CREATE TRIGGER IF NOT EXISTS repair_payments_sync_uid AFTER INSERT ON repair_payments BEGIN
  INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES ('repair_payments', NEW.id, lower(hex(randomblob(16))));
END;
CREATE TRIGGER IF NOT EXISTS repair_status_history_sync_uid AFTER INSERT ON repair_status_history BEGIN
  INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES ('repair_status_history', NEW.id, lower(hex(randomblob(16))));
END;
CREATE TRIGGER IF NOT EXISTS supplier_purchases_sync_uid AFTER INSERT ON supplier_purchases BEGIN
  INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES ('supplier_purchases', NEW.id, lower(hex(randomblob(16))));
END;
CREATE TRIGGER IF NOT EXISTS supplier_payments_sync_uid AFTER INSERT ON supplier_payments BEGIN
  INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES ('supplier_payments', NEW.id, lower(hex(randomblob(16))));
END;
CREATE TRIGGER IF NOT EXISTS supplier_payment_allocations_sync_uid AFTER INSERT ON supplier_payment_allocations BEGIN
  INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES ('supplier_payment_allocations', NEW.id, lower(hex(randomblob(16))));
END;
CREATE TRIGGER IF NOT EXISTS stock_movements_sync_uid AFTER INSERT ON stock_movements BEGIN
  INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES ('stock_movements', NEW.id, lower(hex(randomblob(16))));
END;
CREATE TRIGGER IF NOT EXISTS capital_transactions_sync_uid AFTER INSERT ON capital_transactions BEGIN
  INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES ('capital_transactions', NEW.id, lower(hex(randomblob(16))));
END;
CREATE TRIGGER IF NOT EXISTS profit_transactions_sync_uid AFTER INSERT ON profit_transactions BEGIN
  INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES ('profit_transactions', NEW.id, lower(hex(randomblob(16))));
END;
