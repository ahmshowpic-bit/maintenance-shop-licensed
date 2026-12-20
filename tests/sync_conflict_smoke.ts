/**
 * Rows both devices changed (protocol 2). Two gates are asserted here:
 *   1. applying the same bundle twice duplicates no stock or cash movement;
 *   2. a field both devices changed is never decided by the merge: it is filed as a question and the live row keeps
 *      his value until he answers (DV-0156: his edit was replaced with no chooser on screen); different-field edits
 *      both apply, and a sequential edit made after seeing the agreed value applies normally.
 * Run from backend/: npx tsx ../tests-android/conflict-proof.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { applyMergeBundle, MERGE_ORDER, openReview, type MergeBundle } from '../backend/src/core/sync/merge';
import { openConflictCount, openConflicts, resolveConflict } from '../backend/src/core/sync/conflicts';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-conflict-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const openDb = (n: string) => { const o = openDatabase({ path: path.join(tmp, n), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return o; };
const A = openDb('a.db'); const B = openDb('b.db');
const a = new NodeADb(A.db);

B.db.prepare("INSERT INTO categories (name) VALUES ('قطع')").run();
B.db.prepare("INSERT INTO items (name, name_norm, category_id, sell_price, purchase_price, quantity) VALUES ('شاشة','شاشة',1,90000,60000,0)").run();
B.db.prepare("INSERT INTO stock_movements (item_id, change_qty, reason, price_at_time) VALUES (1,5,'opening_balance',60000)").run();
B.db.prepare("INSERT INTO customers (name) VALUES ('محمد')").run();
B.db.prepare("INSERT INTO repairs (repair_number, device_code, customer_id, parts_total, labor_cost, discount, total, status) VALUES (1,'DV-0001',1,90000,20000,0,110000,'in_repair')").run();
B.db.prepare("INSERT INTO repair_items (repair_id, item_id, item_name, quantity, price_at_time, cost_at_time) VALUES (1,1,'شاشة',1,90000,60000)").run();
B.db.prepare("INSERT INTO stock_movements (item_id, change_qty, reason, ref_type, ref_id) VALUES (1,-1,'repair_usage','repair',1)").run();
B.db.prepare("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id) VALUES (60000,'repair_collection','repair',1)").run();

const dump = (db: Database.Database): MergeBundle => {
  const rows: MergeBundle['rows'] = {};
  for (const t of MERGE_ORDER) rows[t] = db.prepare(`SELECT * FROM ${t}`).all() as Record<string, unknown>[];
  return { from: 'computer', rows };
};
const bundle = dump(B.db);
const first = await applyMergeBundle(a, bundle);
check('the clean merge files nothing', first.conflicts.length === 0 && (await openConflictCount(a)) === 0);
const localRepair = A.db.prepare("SELECT * FROM repairs WHERE repair_number = 1").get() as { id: number; labor_cost: number; total: number };
const movements = () => (A.db.prepare('SELECT count(*) AS n FROM stock_movements').get() as { n: number }).n;
const cash = () => (A.db.prepare('SELECT count(*) AS n FROM capital_transactions').get() as { n: number }).n;
const movesAfterFirst = movements(), cashAfterFirst = cash();
check('the merge brought the two stock movements and one cash row', movesAfterFirst === 2 && cashAfterFirst === 1, `moves=${movesAfterFirst} cash=${cashAfterFirst}`);

// gate 1: the same bundle again must add nothing at all
const second = await applyMergeBundle(a, bundle);
check('gate 1: applying the same bundle twice duplicates no stock movement', movements() === movesAfterFirst, `${movements()} vs ${movesAfterFirst}`);
check('gate 1: and no cash movement', cash() === cashAfterFirst);
check('gate 1: and inserts nothing anywhere', Object.values(second.inserted).reduce((s, n) => s + n, 0) === 0);

// gate 2: he edits the same fields here, the other device edits them there, from the same base.
// The incoming edit was accepted by Firestore; the local one was not yet. First accepted wins, loser logged.
A.db.prepare("UPDATE repairs SET labor_cost = 25000, total = 115000, updated_by = 'المدير' WHERE id = ?").run(localRepair.id);
B.db.prepare("UPDATE repairs SET labor_cost = 30000, total = 120000 WHERE repair_number = 1").run();
const accepted = (rows: MergeBundle['rows'], base: Record<string, unknown>, seq: number): MergeBundle => ({
  from: 'pc',
  rows: { ...rows, repairs: (rows.repairs ?? []).map((r) => ({ ...r,
    __base: { fields: base, deleted: false }, __changed: Object.keys(base),
    __acceptedAt: '2026-12-17T10:00:00.000Z', __author: 'pc', __seq: seq })) },
});
const third = await applyMergeBundle(a, accepted(dump(B.db).rows, { labor_cost: 20000, total: 110000 }, 10));
check('gate 2: a same-field two-sided edit is filed as a question, not decided', third.conflicts.length === 1 && (await openConflictCount(a)) === 1, JSON.stringify(third.conflicts));
const liveCost = () => (A.db.prepare('SELECT labor_cost FROM repairs WHERE id = ?').get(localRepair.id) as { labor_cost: number }).labor_cost;
check('gate 2: his own value stays on the live row until he answers', liveCost() === 25000, `labor_cost=${liveCost()}`);
const q2 = (await openConflicts(a))[0];
check('gate 2: the question shows both versions side by side',
  !!q2 && q2.reason === 'changed-here' && q2.fields.some((f) => f.column === 'labor_cost' && Number(f.local) === 25000 && Number(f.remote) === 30000),
  JSON.stringify(q2?.fields ?? []));
if (q2) await resolveConflict(a, q2.id, 'remote');
check('gate 2: his answer lands and closes the question', liveCost() === 30000 && (await openConflictCount(a)) === 0, `labor_cost=${liveCost()}`);
const review1 = await openReview(a);
check('gate 2: nothing was silently overwritten behind his back', review1.filter((e) => e.tbl === 'repairs' && e.column === 'labor_cost').length === 0,
  JSON.stringify(review1.map((e) => [e.column, e.kept, e.lost])));

// re-applying the same accepted edit changes nothing and logs nothing new
await applyMergeBundle(a, accepted(dump(B.db).rows, { labor_cost: 20000, total: 110000 }, 10));
check('re-applying keeps the row and adds no second review entry',
  (A.db.prepare('SELECT labor_cost FROM repairs WHERE id = ?').get(localRepair.id) as { labor_cost: number }).labor_cost === 30000
  && (await openReview(a)).length === review1.length);

// a sequential edit — made after seeing the accepted value, so that value is its base — applies normally
B.db.prepare("UPDATE repairs SET labor_cost = 40000, total = 130000 WHERE repair_number = 1").run();
await applyMergeBundle(a, accepted(dump(B.db).rows, { labor_cost: 30000, total: 120000 }, 11));
check('a sequential edit applies with no question and no review entry',
  (A.db.prepare('SELECT labor_cost FROM repairs WHERE id = ?').get(localRepair.id) as { labor_cost: number }).labor_cost === 40000
  && (await openReview(a)).length === review1.length && (await openConflictCount(a)) === 0);

// different fields on the two devices: both apply, neither is lost
A.db.prepare("UPDATE repairs SET notes = 'من هنا' WHERE id = ?").run(localRepair.id);
B.db.prepare("UPDATE repairs SET status = 'ready' WHERE repair_number = 1").run();
await applyMergeBundle(a, accepted(dump(B.db).rows, { status: 'in_repair' }, 12));
const bothFields = A.db.prepare('SELECT notes, status, customer_id FROM repairs WHERE id = ?').get(localRepair.id) as { notes: string; status: string; customer_id: number };
check('different-field edits both apply', bothFields.notes === 'من هنا' && bothFields.status === 'ready', JSON.stringify(bothFields));
const localCustomer = A.db.prepare("SELECT id FROM customers WHERE name = 'محمد'").get() as { id: number };
const lineRepairId = (A.db.prepare('SELECT repair_id FROM repair_items').get() as { repair_id: number }).repair_id;
check('its references still point at the LOCAL rows', bothFields.customer_id === localCustomer.id && lineRepairId === localRepair.id, `customer=${localCustomer.id} line.repair_id=${lineRepairId} repair=${localRepair.id}`);
check('and the next apply is quiet', (await applyMergeBundle(a, dump(B.db))).conflicts.length === 0);
check('no stock or cash movement was duplicated by any of it', movements() === movesAfterFirst && cash() === cashAfterFirst, `moves=${movements()} cash=${cash()}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
