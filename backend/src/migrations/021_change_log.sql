-- 021_change_log: what changed on THIS device, in order, so a later sync can send exactly the difference instead of
-- comparing whole tables. Additive: one new table, one one-row state table, and one trigger per table per operation.
--
--   change_log(tbl, row_id, op)   append-only, ordered by seq; sent_at stays NULL until another device has it
--   sync_state.applying = 1       set while rows FROM another device are being written, so they never echo back
--
-- The triggers fire only while applying = 0. Every write is logged, including the app's own stamp of updated_by, so one
-- save can appear as two entries for the same row; the merge treats (tbl, row_id) as the unit and that is harmless.
-- Ledger tables are insert-only (their triggers abort UPDATE/DELETE), so they only ever log 'insert'.
-- Device-local tables (settings, activity_log, security_events, repair_photos) are deliberately NOT logged.
-- item_compatible_models is WITHOUT ROWID (composite key) and is the one table NOT logged: its rows only change when an
-- item or a device model does, and both of those are logged.

CREATE TABLE sync_state (
  id       INTEGER PRIMARY KEY CHECK (id = 1),
  applying INTEGER NOT NULL DEFAULT 0 CHECK (applying IN (0, 1))
) STRICT;
INSERT INTO sync_state (id, applying) VALUES (1, 0);

CREATE TABLE change_log (
  seq     INTEGER PRIMARY KEY AUTOINCREMENT,
  at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  tbl     TEXT NOT NULL,
  row_id  INTEGER NOT NULL,
  op      TEXT NOT NULL CHECK (op IN ('insert', 'update', 'delete')),
  actor   TEXT,
  sent_at TEXT
) STRICT;
CREATE INDEX ix_change_log_pending ON change_log(seq) WHERE sent_at IS NULL;
CREATE INDEX ix_change_log_row ON change_log(tbl, row_id);





CREATE TRIGGER trg_changelog_items_ai AFTER INSERT ON items WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('items', new.id, 'insert', new.updated_by); END;
CREATE TRIGGER trg_changelog_items_au AFTER UPDATE ON items WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('items', new.id, 'update', new.updated_by); END;
CREATE TRIGGER trg_changelog_items_ad AFTER DELETE ON items WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('items', old.id, 'delete', old.updated_by); END;

CREATE TRIGGER trg_changelog_customers_ai AFTER INSERT ON customers WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('customers', new.id, 'insert', new.updated_by); END;
CREATE TRIGGER trg_changelog_customers_au AFTER UPDATE ON customers WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('customers', new.id, 'update', new.updated_by); END;
CREATE TRIGGER trg_changelog_customers_ad AFTER DELETE ON customers WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('customers', old.id, 'delete', old.updated_by); END;

CREATE TRIGGER trg_changelog_suppliers_ai AFTER INSERT ON suppliers WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('suppliers', new.id, 'insert', new.updated_by); END;
CREATE TRIGGER trg_changelog_suppliers_au AFTER UPDATE ON suppliers WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('suppliers', new.id, 'update', new.updated_by); END;
CREATE TRIGGER trg_changelog_suppliers_ad AFTER DELETE ON suppliers WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('suppliers', old.id, 'delete', old.updated_by); END;

CREATE TRIGGER trg_changelog_repairs_ai AFTER INSERT ON repairs WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('repairs', new.id, 'insert', new.updated_by); END;
CREATE TRIGGER trg_changelog_repairs_au AFTER UPDATE ON repairs WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('repairs', new.id, 'update', new.updated_by); END;
CREATE TRIGGER trg_changelog_repairs_ad AFTER DELETE ON repairs WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('repairs', old.id, 'delete', old.updated_by); END;

CREATE TRIGGER trg_changelog_repair_items_ai AFTER INSERT ON repair_items WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('repair_items', new.id, 'insert', new.updated_by); END;
CREATE TRIGGER trg_changelog_repair_items_au AFTER UPDATE ON repair_items WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('repair_items', new.id, 'update', new.updated_by); END;
CREATE TRIGGER trg_changelog_repair_items_ad AFTER DELETE ON repair_items WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('repair_items', old.id, 'delete', old.updated_by); END;

CREATE TRIGGER trg_changelog_repair_payments_ai AFTER INSERT ON repair_payments WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('repair_payments', new.id, 'insert', new.updated_by); END;
CREATE TRIGGER trg_changelog_repair_payments_au AFTER UPDATE ON repair_payments WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('repair_payments', new.id, 'update', new.updated_by); END;
CREATE TRIGGER trg_changelog_repair_payments_ad AFTER DELETE ON repair_payments WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('repair_payments', old.id, 'delete', old.updated_by); END;

CREATE TRIGGER trg_changelog_technicians_ai AFTER INSERT ON technicians WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('technicians', new.id, 'insert', new.updated_by); END;
CREATE TRIGGER trg_changelog_technicians_au AFTER UPDATE ON technicians WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('technicians', new.id, 'update', new.updated_by); END;
CREATE TRIGGER trg_changelog_technicians_ad AFTER DELETE ON technicians WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('technicians', old.id, 'delete', old.updated_by); END;

CREATE TRIGGER trg_changelog_categories_ai AFTER INSERT ON categories WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('categories', new.id, 'insert', NULL); END;
CREATE TRIGGER trg_changelog_categories_au AFTER UPDATE ON categories WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('categories', new.id, 'update', NULL); END;
CREATE TRIGGER trg_changelog_categories_ad AFTER DELETE ON categories WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('categories', old.id, 'delete', NULL); END;

CREATE TRIGGER trg_changelog_device_models_ai AFTER INSERT ON device_models WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('device_models', new.id, 'insert', NULL); END;
CREATE TRIGGER trg_changelog_device_models_au AFTER UPDATE ON device_models WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('device_models', new.id, 'update', NULL); END;
CREATE TRIGGER trg_changelog_device_models_ad AFTER DELETE ON device_models WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('device_models', old.id, 'delete', NULL); END;

CREATE TRIGGER trg_changelog_supplier_purchases_ai AFTER INSERT ON supplier_purchases WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('supplier_purchases', new.id, 'insert', NULL); END;
CREATE TRIGGER trg_changelog_supplier_purchases_au AFTER UPDATE ON supplier_purchases WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('supplier_purchases', new.id, 'update', NULL); END;
CREATE TRIGGER trg_changelog_supplier_purchases_ad AFTER DELETE ON supplier_purchases WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('supplier_purchases', old.id, 'delete', NULL); END;

CREATE TRIGGER trg_changelog_supplier_payments_ai AFTER INSERT ON supplier_payments WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('supplier_payments', new.id, 'insert', NULL); END;
CREATE TRIGGER trg_changelog_supplier_payments_au AFTER UPDATE ON supplier_payments WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('supplier_payments', new.id, 'update', NULL); END;
CREATE TRIGGER trg_changelog_supplier_payments_ad AFTER DELETE ON supplier_payments WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('supplier_payments', old.id, 'delete', NULL); END;

CREATE TRIGGER trg_changelog_supplier_payment_allocations_ai AFTER INSERT ON supplier_payment_allocations WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('supplier_payment_allocations', new.id, 'insert', NULL); END;
CREATE TRIGGER trg_changelog_supplier_payment_allocations_au AFTER UPDATE ON supplier_payment_allocations WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('supplier_payment_allocations', new.id, 'update', NULL); END;
CREATE TRIGGER trg_changelog_supplier_payment_allocations_ad AFTER DELETE ON supplier_payment_allocations WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('supplier_payment_allocations', old.id, 'delete', NULL); END;

CREATE TRIGGER trg_changelog_stock_movements_ai AFTER INSERT ON stock_movements WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('stock_movements', new.id, 'insert', NULL); END;
CREATE TRIGGER trg_changelog_stock_movements_au AFTER UPDATE ON stock_movements WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('stock_movements', new.id, 'update', NULL); END;
CREATE TRIGGER trg_changelog_stock_movements_ad AFTER DELETE ON stock_movements WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('stock_movements', old.id, 'delete', NULL); END;

CREATE TRIGGER trg_changelog_capital_transactions_ai AFTER INSERT ON capital_transactions WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('capital_transactions', new.id, 'insert', NULL); END;
CREATE TRIGGER trg_changelog_capital_transactions_au AFTER UPDATE ON capital_transactions WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('capital_transactions', new.id, 'update', NULL); END;
CREATE TRIGGER trg_changelog_capital_transactions_ad AFTER DELETE ON capital_transactions WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('capital_transactions', old.id, 'delete', NULL); END;

CREATE TRIGGER trg_changelog_profit_transactions_ai AFTER INSERT ON profit_transactions WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('profit_transactions', new.id, 'insert', NULL); END;
CREATE TRIGGER trg_changelog_profit_transactions_au AFTER UPDATE ON profit_transactions WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('profit_transactions', new.id, 'update', NULL); END;
CREATE TRIGGER trg_changelog_profit_transactions_ad AFTER DELETE ON profit_transactions WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('profit_transactions', old.id, 'delete', NULL); END;

CREATE TRIGGER trg_changelog_repair_status_history_ai AFTER INSERT ON repair_status_history WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('repair_status_history', new.id, 'insert', NULL); END;
CREATE TRIGGER trg_changelog_repair_status_history_au AFTER UPDATE ON repair_status_history WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('repair_status_history', new.id, 'update', NULL); END;
CREATE TRIGGER trg_changelog_repair_status_history_ad AFTER DELETE ON repair_status_history WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('repair_status_history', old.id, 'delete', NULL); END;
