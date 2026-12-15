// Run: npx tsx tests/sync_update_journal_smoke.ts — is an UPDATE recorded in the journal?
// On his PC a new repair reached the phone while a status change did not, so the question is not "are the triggers
// there" (48 are) but "does an UPDATE actually write a journal row on a database shaped like his". This walks every
// synced table's update trigger, then does the update he did — a repair status change, inside a transaction, the way the
// app writes it — and asserts the row appears.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'update-journal-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const o = openDatabase({ path: path.join(tmp, 'shop.db'), key: crypto.randomBytes(32) });
migrate({ db: o.db, dir, capabilities: caps });
const db = o.db;

const journal = (): Array<{ tbl: string; row_id: number; op: string }> =>
  db.prepare('SELECT tbl, row_id, op FROM change_log ORDER BY seq').all() as Array<{ tbl: string; row_id: number; op: string }>;

// 1. every synced table has its update trigger, attached to the right table, gated on the apply flag
const TABLES = ['capital_transactions', 'categories', 'customers', 'device_models', 'items', 'profit_transactions', 'repair_items',
  'repair_payments', 'repair_status_history', 'repairs', 'stock_movements', 'supplier_payment_allocations', 'supplier_payments',
  'supplier_purchases', 'suppliers', 'technicians'];
const missing: string[] = []; const wrongTable: string[] = []; const noGate: string[] = [];
for (const t of TABLES) {
  const trg = db.prepare(`SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'trigger' AND name = ?`).get(`trg_changelog_${t}_au`) as { name: string; tbl_name: string; sql: string } | undefined;
  if (!trg) { missing.push(t); continue; }
  if (trg.tbl_name !== t) wrongTable.push(`${t}->${trg.tbl_name}`);
  if (!/AFTER UPDATE ON/i.test(trg.sql) || !/applying/i.test(trg.sql)) noGate.push(t);
}
check('every synced table has an update trigger', missing.length === 0, missing.join(', ') || `${TABLES.length} tables`);
check('each one is attached to its own table', wrongTable.length === 0, wrongTable.join(', ') || 'all 16');
check('and each one is gated on the apply flag', noGate.length === 0, noGate.join(', ') || 'all 16');

// 2. the write he did: a repair status change, inside a transaction, on a row shaped like his (no prefix, no updated_by)
db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد مصطفى','0100')").run();
db.prepare(`INSERT INTO repairs (repair_number, device_code, code_prefix, code_number, customer_id, labor_cost, total, status, problem, updated_by)
            VALUES (167,'DV-0167',NULL,167,1,50000,50000,'in_repair','شاشة',NULL)`).run();
const repairId = (db.prepare('SELECT id FROM repairs ORDER BY id DESC LIMIT 1').get() as { id: number }).id;
const before = journal().length;
db.transaction(() => { db.prepare("UPDATE repairs SET status = 'ready', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(repairId); })();
const added = journal().slice(before);
check('a status change inside a transaction writes one journal row', added.length === 1, JSON.stringify(added));
check('and it is an update of that repair', added[0]?.tbl === 'repairs' && added[0]?.op === 'update' && added[0]?.row_id === repairId, JSON.stringify(added[0] ?? {}));
check('the row really changed', (db.prepare('SELECT status FROM repairs WHERE id = ?').get(repairId) as { status: string }).status === 'ready');

// 3. an update that changes nothing still has to be recorded: the other device has to learn that this device touched it
const before2 = journal().length;
db.prepare('UPDATE repairs SET status = ? WHERE id = ?').run('ready', repairId);
check('an update with the same value is still recorded', journal().length === before2 + 1, `${journal().length - before2} rows`);

// 4. a customer edit, and an update of a seeded reference row, so this is not a repairs-only answer
const custId = (db.prepare('SELECT id FROM customers ORDER BY id LIMIT 1').get() as { id: number }).id;
const before3 = journal().length;
db.prepare("UPDATE customers SET phone = '0111' WHERE id = ?").run(custId);
// every other table that already holds a row: a reference table a fresh database did not seed is skipped, not faked
const probed: Array<[string, string]> = [['categories', 'name'], ['device_models', 'name'], ['items', 'name'], ['suppliers', 'name']]
  .filter(([t]) => !!(db.prepare(`SELECT 1 AS x FROM "${t}" LIMIT 1`).get()));
for (const [t, c] of probed) db.prepare(`UPDATE "${t}" SET "${c}" = "${c}" WHERE id = (SELECT MIN(id) FROM "${t}")`).run();
const three = journal().slice(before3);
check('a customer edit and every seeded reference table are recorded too',
  three.length === 1 + probed.length && three[0]?.tbl === 'customers' && probed.every(([t]) => three.some((r) => r.tbl === t)),
  `${JSON.stringify(three)} | probed ${probed.map(([t]) => t).join(',') || 'none'}`);

// 5. and the same update is NOT recorded while the apply window is open: that is the flag's whole job
db.prepare('UPDATE sync_state SET applying = 1 WHERE id = 1').run();
const before4 = journal().length;
db.prepare("UPDATE repairs SET status = 'delivered' WHERE id = ?").run(repairId);
check('with the apply window open nothing is recorded', journal().length === before4, `${journal().length - before4} rows`);
db.prepare('UPDATE sync_state SET applying = 0 WHERE id = 1').run();
db.prepare("UPDATE repairs SET notes = 'بعد' WHERE id = ?").run(repairId);
check('and it records again once the window closes', journal().length === before4 + 1, `${journal().length - before4} rows`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
