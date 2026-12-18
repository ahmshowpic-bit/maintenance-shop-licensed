// Run: npx tsx tests/sync_refusal_smoke.ts — a refusal of ONE row must not kill the exchange (Windows side of the same fix).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { applyMergeBundle, isRowRejection } from '../backend/src/core/sync/merge';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'refusal-win-'));
const o = openDatabase({ path: path.join(tmp, 'db.sqlite'), key: crypto.randomBytes(32) });
migrate({ db: o.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: { sqliteVersion: '3.50', fts5: true, fts5Trigram: true } });
const db = new NodeADb(o.db);

check('our own trigger refusal is a row refusal', isRowRejection(new Error('PROFIT_OVERDRAW: amount exceeds profit balance')));
check('so is a SQLite constraint text', isRowRejection(new Error('CHECK constraint failed: total >= 0')));
check('a real failure is not dressed up as a row refusal', !isRowRejection(new Error('database is locked')));

// A profit withdrawal arriving by sync is authoritative and may land before the collection that funded it,
// so the owner-edit overdraw guard is lifted inside the apply transaction (and restored after it). A row the
// database itself refuses (here: a duplicate item code) is still held on its own, without killing the bundle.
o.db.prepare("INSERT INTO items (name, name_norm, category_id, internal_code, purchase_price, sell_price) VALUES ('شاشة محلية', 'شاشهمحليه', 1, 'DUP-1', 100, 200)").run();
const r = await applyMergeBundle(db, { from: 'android', rows: {
  categories: [{ id: 1, name: 'شاشة' }],
  customers: [{ id: 1, name: 'محمد', phone: '0100' }],
  items: [{ id: 2, name: 'شاشة الهاتف', name_norm: 'شاشهالهاتف', category_id: 1, internal_code: 'DUP-1', purchase_price: 100, sell_price: 200 }],
  profit_transactions: [{ id: 2, kind: 'withdraw', amount: -50000, note: 'سحب', created_at: '2026-12-16T09:00:00Z' }],
} } as never);
check('the bundle did not fail', r !== null && r !== undefined);
check('the good row was applied', (o.db.prepare("SELECT COUNT(*) AS n FROM customers WHERE name = 'محمد'").get() as { n: number }).n === 1);
check('the synced withdrawal was applied, not refused by the owner-edit guard',
  (o.db.prepare("SELECT COUNT(*) AS n FROM profit_transactions WHERE amount = -50000").get() as { n: number }).n === 1);
let localRefused = false;
try { o.db.prepare("INSERT INTO profit_transactions (amount, kind) VALUES (-1, 'withdraw')").run(); } catch { localRefused = true; }
check('the overdraw guard is restored for local withdrawals after the bundle', localRefused);
check('the refused row is held with a reason he can act on', (r.rejected ?? []).length === 1 && /بالكود نفسه/.test((r.rejected ?? [])[0]?.why ?? ''), JSON.stringify(r.rejected));
check('and it is on the card', (o.db.prepare("SELECT COUNT(*) AS n FROM sync_conflict WHERE reason = 'rejected'").get() as { n: number }).n === 1);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
