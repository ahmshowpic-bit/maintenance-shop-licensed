/**
 * Phase 2 merge: another device's rows land in this database with NEW ids, and every reference follows them.
 * Two real databases with the same schema: B holds the incoming shop work, A receives it.
 * Run from backend/: npx tsx ../tests-android/merge-proof.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { applyMergeBundle, MERGE_ORDER, openReview, snapshotOf, type MergeBundle } from '../backend/src/core/sync/merge';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-merge-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const open = (name: string) => { const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return o; };

const A = open('a.db'); const B = open('b.db');
const a = new NodeADb(A.db); const b = new NodeADb(B.db);

// B: a shop's work, with B's own small ids
B.db.prepare("INSERT INTO categories (name) VALUES ('قطع')").run();
B.db.prepare("INSERT INTO device_models (name, name_norm) VALUES ('A52','a52')").run();
B.db.prepare("INSERT INTO items (name, name_norm, category_id, sell_price, purchase_price, quantity, updated_by) VALUES ('شاشة A52','شاشة a52',1,90000,60000,0,'أحمد')").run();
B.db.prepare("INSERT INTO stock_movements (item_id, change_qty, reason, price_at_time) VALUES (1, 5, 'opening_balance', 60000)").run();
B.db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد سيد','01000000002')").run();
B.db.prepare("INSERT INTO repairs (repair_number, device_code, code_prefix, customer_id, device_model, parts_total, labor_cost, discount, total, status, updated_by) VALUES (1,'DV-0001','PC',1,'A52',90000,20000,0,110000,'delivered','أحمد')").run();
B.db.prepare("INSERT INTO repair_items (repair_id, item_id, item_name, quantity, price_at_time, cost_at_time) VALUES (1,1,'شاشة A52',1,90000,60000)").run();
B.db.prepare("INSERT INTO repair_payments (repair_id, amount) VALUES (1, 110000)").run();
B.db.prepare("INSERT INTO repair_status_history (repair_id, from_status, to_status) VALUES (1,'in_repair','delivered')").run();
B.db.prepare("INSERT INTO stock_movements (item_id, change_qty, reason, ref_type, ref_id) VALUES (1, -1, 'repair_usage', 'repair', 1)").run();
B.db.prepare("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id) VALUES (60000,'repair_collection','repair',1)").run();
B.db.prepare("INSERT INTO profit_transactions (amount, kind, ref_type, ref_id) VALUES (50000,'repair_collection','repair',1)").run();

// A: its own pre-existing work, so the merge has to keep both
A.db.prepare("INSERT INTO categories (name) VALUES ('بطاريات')").run();
A.db.prepare("INSERT INTO customers (name) VALUES ('عميل المحل')").run();
A.db.prepare("INSERT INTO repairs (repair_number, device_code, customer_id, labor_cost, total, status) VALUES (7,'DV-0007',1,5000,5000,'in_repair')").run();

const dump = (db: Database.Database): MergeBundle => {
  const rows: MergeBundle['rows'] = {};
  for (const t of MERGE_ORDER) rows[t] = db.prepare(`SELECT * FROM ${t}`).all() as Record<string, unknown>[];
  return { from: 'computer', rows };
};
const bundle = dump(B.db);
const logBefore = (A.db.prepare('SELECT count(*) AS n FROM change_log').get() as { n: number }).n;
const r1 = await applyMergeBundle(a, bundle);

check('every incoming row is inserted', Object.values(r1.inserted).reduce((s, n) => s + n, 0) === 12, JSON.stringify(r1.inserted));
check('nothing conflicts on a clean merge', r1.conflicts.length === 0, JSON.stringify(r1.conflicts));
check('the journal stayed silent while the merge wrote (no echo back)', (A.db.prepare('SELECT count(*) AS n FROM change_log').get() as { n: number }).n === logBefore, `before=${logBefore}`);

const aRepair = A.db.prepare("SELECT * FROM repairs WHERE repair_number = 1").get() as Record<string, unknown>;
check('the incoming repair got a NEW local id, not the other device id', Number(aRepair.id) !== 1, `local id ${aRepair.id}`);
check('this device keeps its own repair untouched', (A.db.prepare('SELECT count(*) AS n FROM repairs WHERE repair_number = 7').get() as { n: number }).n === 1);
const aCustomer = A.db.prepare("SELECT * FROM customers WHERE name = 'محمد سيد'").get() as { id: number };
const aItem = A.db.prepare("SELECT * FROM items WHERE name = 'شاشة A52'").get() as { id: number };
check('its customer reference points at the LOCAL customer row', Number(aRepair.customer_id) === aCustomer.id && aCustomer.id !== 1, `repair.customer_id=${aRepair.customer_id} customer.id=${aCustomer.id}`);
const aLine = A.db.prepare('SELECT * FROM repair_items').get() as { repair_id: number; item_id: number };
check('the part line points at the LOCAL repair and the LOCAL item', aLine.repair_id === Number(aRepair.id) && aLine.item_id === aItem.id, JSON.stringify(aLine));
const aPay = A.db.prepare('SELECT * FROM repair_payments').get() as { repair_id: number };
check('the payment points at the LOCAL repair', aPay.repair_id === Number(aRepair.id));
const aHist = A.db.prepare('SELECT * FROM repair_status_history').get() as { repair_id: number };
check('the status history points at the LOCAL repair', aHist.repair_id === Number(aRepair.id));
const aMove = A.db.prepare("SELECT * FROM stock_movements WHERE reason = 'repair_usage'").get() as { item_id: number; ref_id: number };
check('the stock movement points at the LOCAL item and the LOCAL repair (polymorphic ref)', aMove.item_id === aItem.id && aMove.ref_id === Number(aRepair.id), JSON.stringify(aMove));
const aCap = A.db.prepare('SELECT * FROM capital_transactions').get() as { ref_id: number };
const aProfit = A.db.prepare('SELECT * FROM profit_transactions').get() as { ref_id: number };
check('the capital and profit rows point at the LOCAL repair', aCap.ref_id === Number(aRepair.id) && aProfit.ref_id === Number(aRepair.id));
check('the money still adds up on the local row (parts + labour = total)', (A.db.prepare('SELECT total FROM repairs WHERE id = ?').get(Number(aRepair.id)) as { total: number }).total === 110000);

// the same bundle again: recognised, nothing duplicated
const r2 = await applyMergeBundle(a, bundle);
check('a second apply inserts nothing', Object.values(r2.inserted).reduce((s, n) => s + n, 0) === 0, JSON.stringify(r2.inserted));
check('and reports the rows as unchanged', r2.unchanged >= 11 && r2.conflicts.length === 0, `unchanged=${r2.unchanged} conflicts=${r2.conflicts.length}`);
check('the shop has one of each row, not two', (A.db.prepare('SELECT count(*) AS n FROM repairs').get() as { n: number }).n === 2 && (A.db.prepare('SELECT count(*) AS n FROM repair_items').get() as { n: number }).n === 1);

// this device changes the row, and the SAME version arrives again: the other device has not changed anything, it just
// has not heard about our edit yet. That is not a question — asking was the bug he saw live.
A.db.prepare("UPDATE repairs SET labor_cost = 25000, total = 115000, updated_by = 'المدير' WHERE id = ?").run(Number(aRepair.id));
const rStale = await applyMergeBundle(a, bundle);
// Protocol 2: the agreed version carries no changed field against the base, so it is simply unchanged —
// no question, no review entry, and the local edit is not overwritten. (It used to be reported in `skipped`.)
check('the version we already agreed on coming back asks nothing', rStale.conflicts.length === 0 && (rStale.reviewed ?? 0) === 0 && rStale.unchanged >= 1, JSON.stringify({ conflicts: rStale.conflicts, reviewed: rStale.reviewed, unchanged: rStale.unchanged }));
check('and it does not overwrite the edit made here', (A.db.prepare('SELECT labor_cost FROM repairs WHERE id = ?').get(Number(aRepair.id)) as { labor_cost: number }).labor_cost === 25000);

// Now the other device really does change the same fields from the same base. His decision on Dec 13: a pop-up showing
// both versions and the owner chooses. So this is a QUESTION, even though the incoming edit was accepted by the server
// first and the local one was never accepted — acceptance order was the rule before that decision, and it is superseded.
// The live row keeps his value, nothing is written, and the baseline does not move.
const changed: MergeBundle = { from: 'computer', rows: { ...bundle.rows, repairs: (bundle.rows.repairs ?? []).map((r) => (Number(r.id) === 1
  ? { ...r, labor_cost: 30000, total: 120000, __base: { fields: { labor_cost: 20000, total: 110000 }, deleted: false },
      __changed: ['labor_cost', 'total'], __acceptedAt: '2026-12-17T10:00:00.000Z', __author: 'pc', __seq: 9 } : r)) } };
const r3 = await applyMergeBundle(a, changed);
check('a same-field edit from the same base is a question, not a silent win',
  r3.conflicts.length === 1 && r3.conflicts[0]?.reason === 'changed-here', JSON.stringify(r3.conflicts));
check('and his value is still the one on the row', (A.db.prepare('SELECT labor_cost FROM repairs WHERE id = ?').get(Number(aRepair.id)) as { labor_cost: number }).labor_cost === 25000);
const question = A.db.prepare("SELECT tbl, remote_id, local_id, reason, resolved_at FROM sync_conflict WHERE tbl = 'repairs' AND resolved_at IS NULL").get() as { reason: string; local_id: number } | undefined;
check('the question is on the screen for him to answer', question?.reason === 'changed-here' && question.local_id === Number(aRepair.id), JSON.stringify(question));
const review = await openReview(a);
check('nothing was quietly decided behind the question', !review.some((e) => e.tbl === 'repairs' && e.column === 'labor_cost' && e.lost === '25000'),
  JSON.stringify(review.map((e) => [e.column, e.kept, e.lost])));
// The same edit arriving again does not wear the question down: his value stays until he answers it himself.
const again3 = await applyMergeBundle(a, changed);
check('the same edit arriving again still does not replace his value',
  (A.db.prepare('SELECT labor_cost FROM repairs WHERE id = ?').get(Number(aRepair.id)) as { labor_cost: number }).labor_cost === 25000
  && (A.db.prepare("SELECT COUNT(*) AS n FROM sync_conflict WHERE tbl = 'repairs' AND resolved_at IS NULL").get() as { n: number }).n === 1,
  JSON.stringify(again3.conflicts));

// a row whose parent never arrived cannot be applied: it is reported, not guessed
const orphan: MergeBundle = { from: 'computer', rows: { repairs: [{ ...bundle.rows.repairs![0], id: 999, customer_id: 424242, repair_number: 55, device_code: 'PC-0055' }] } };
const r4 = await applyMergeBundle(a, orphan);
check('a reference we have never seen is held as waiting, not inserted', r4.waiting?.some((w) => w.tbl === 'repairs') === true && (A.db.prepare('SELECT count(*) AS n FROM repairs WHERE repair_number = 55').get() as { n: number }).n === 0, JSON.stringify(r4.waiting ?? []));
check('and it is not a question he has to answer', !r4.conflicts.some((c) => c.reason === 'missing-reference'));
check('it waits in the shape it arrived', (A.db.prepare('SELECT count(*) AS n FROM sync_waiting').get() as { n: number }).n === 1);
check('nothing was half-written by the refused row', (A.db.prepare('SELECT count(*) AS n FROM id_map WHERE remote_id = 999').get() as { n: number }).n === 0);

check('the snapshot comparison is order-independent', snapshotOf({ a: 1, b: 2 }) === snapshotOf({ b: 2, a: 1 }));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
