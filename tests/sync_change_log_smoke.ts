/**
 * Phase 1 change journal (migration 021): every row change on this device is appended in order, rows coming FROM
 * another device do not echo back (applying = 1), and the housekeeping only drops what was already delivered.
 * Run from backend/: npx tsx ../tests-android/change-log-proof.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { markSent, pendingChanges, pruneDelivered, withJournalPaused } from '../backend/src/core/database/changeLog';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-changelog-'));
const opened = openDatabase({ path: path.join(tmp, 'shop.db'), key: crypto.randomBytes(32) });
migrate({ db: opened.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: { sqliteVersion: '3.50', fts5: true, fts5Trigram: true } });
const db = new NodeADb(opened.db);
const raw = opened.db;

// The invariant is per table, not a global total: every synced table needs an insert and an update trigger, and a delete
// trigger too unless the table has no row to delete (shop_profile is a singleton). A pinned total goes red on every additive
// migration and hides which table lost one.
const synced = ['categories', 'device_models', 'items', 'item_compatible_models', 'customers', 'suppliers', 'repairs', 'repair_items',
  'repair_payments', 'repair_status_history', 'supplier_purchases', 'supplier_payments', 'supplier_payment_allocations',
  'stock_movements', 'capital_transactions', 'profit_transactions', 'shop_profile', 'technicians'] as const;
const names = new Set((raw.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'trg_changelog_%'").all() as { name: string }[]).map((r) => r.name));
// the join table's triggers carry its short name, which is how the journal line names it too
const SHORT: Record<string, string> = { item_compatible_models: 'icm' };
const missing = synced.flatMap((t) => {
  const base = SHORT[t] ?? t;
  return [`trg_changelog_${base}_ai`, `trg_changelog_${base}_au`].filter((n) => !names.has(n));
});
check('every synced table journals its inserts and updates', missing.length === 0, missing.join(', ') || `${names.size} triggers`);
check('the journal starts empty and unpaused', (await pendingChanges(db)).length === 0 && (raw.prepare('SELECT applying FROM sync_state WHERE id = 1').get() as { applying: number }).applying === 0);

raw.prepare("INSERT INTO categories (name) VALUES ('قطع')").run();
raw.prepare("INSERT INTO customers (name) VALUES ('عميل')").run();
raw.prepare("INSERT INTO items (name, name_norm, category_id, sell_price, quantity, updated_by) VALUES ('شاشة','شاشة',1,900,0,'أحمد')").run();
let log = await pendingChanges(db);
check('an insert is logged with its table, row and operation', log.some((e) => e.tbl === 'items' && e.rowId === 1 && e.op === 'insert'), JSON.stringify(log.find((e) => e.tbl === 'items')));
check('the person who wrote the row is carried', log.find((e) => e.tbl === 'items')?.actor === 'أحمد');
check('entries come back in order', log.map((e) => e.seq).every((s, i, a) => i === 0 || s > a[i - 1]!));

raw.prepare("UPDATE items SET sell_price = 1000, updated_by = 'محمد' WHERE id = 1").run();
log = await pendingChanges(db);
const lastItem = log.filter((e) => e.tbl === 'items').at(-1);
check('an update is logged', lastItem?.op === 'update' && lastItem.actor === 'محمد');

raw.prepare("DELETE FROM items WHERE id = 1").run();
log = await pendingChanges(db);
check('a delete is logged with the row it removed', log.filter((e) => e.tbl === 'items').at(-1)?.op === 'delete' && log.filter((e) => e.tbl === 'items').at(-1)?.rowId === 1);

// rows coming from the other device must not echo back
const before = (await pendingChanges(db)).length;
await withJournalPaused(db, async () => {
  raw.prepare("INSERT INTO items (name, name_norm, category_id, sell_price, quantity) VALUES ('وارد','وارد',1,500,0)").run();
  raw.prepare("INSERT INTO stock_movements (item_id, change_qty, reason) VALUES (2, 3, 'opening_balance')").run();
});
check('rows written while paused are not logged', (await pendingChanges(db)).length === before);
check('the pause is lifted again', (raw.prepare('SELECT applying FROM sync_state WHERE id = 1').get() as { applying: number }).applying === 0);
raw.prepare("INSERT INTO items (name, name_norm, category_id, sell_price, quantity) VALUES ('محلي','محلي',1,700,0)").run();
check('logging resumes after the pause', (await pendingChanges(db)).length === before + 1);

// ledger rows are insert-only: an update is refused by the ledger trigger and leaves no journal entry
const ledgerBefore = (await pendingChanges(db)).filter((e) => e.tbl === 'stock_movements').length;
let refused = false;
try { raw.prepare('UPDATE stock_movements SET change_qty = 9 WHERE id = 1').run(); } catch { refused = true; }
check('a ledger row still cannot be edited, and nothing is logged', refused && (await pendingChanges(db)).filter((e) => e.tbl === 'stock_movements').length === ledgerBefore);
raw.prepare("INSERT INTO capital_transactions (amount, kind) VALUES (50000, 'deposit')").run();
check('a ledger insert is logged', (await pendingChanges(db)).some((e) => e.tbl === 'capital_transactions' && e.op === 'insert'));

// delivery + housekeeping
log = await pendingChanges(db);
const marked = await markSent(db, log.map((e) => e.seq));
check('delivered entries leave the pending list', marked === log.length && (await pendingChanges(db)).length === 0);
raw.prepare("INSERT INTO customers (name) VALUES ('جديد')").run();
await markSent(db, (await pendingChanges(db)).map((e) => e.seq));
raw.prepare("UPDATE change_log SET at = '2020-01-01T00:00:00.000Z' WHERE sent_at IS NOT NULL").run();   // age the delivered ones
raw.prepare("INSERT INTO customers (name) VALUES ('لسه ما اتبعتش')").run();                            // one undelivered, fresh
const pruned = await pruneDelivered(db, 30, new Date('2026-12-13T00:00:00.000Z'));
const left = raw.prepare('SELECT count(*) AS n FROM change_log').get() as { n: number };
check('housekeeping drops old delivered entries and keeps what was never delivered', pruned > 0 && (await pendingChanges(db)).length === 1, `pruned=${pruned} left=${left.n}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
