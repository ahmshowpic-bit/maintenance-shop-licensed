/**
 * Ledger rows are append-only events identified by uid alone (protocol 2): two identical movements typed on the
 * two devices are two real movements and BOTH land — duplication is judged by movement id only, never by similar
 * numbers. The same movement re-delivered lands once. A wrong movement is corrected by a compensating entry.
 * Run from backend/: npx tsx ../tests-android/ledger-proof.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3-multiple-ciphers';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { applyMergeBundle, bundleFrom, openReview } from '../backend/src/core/sync/merge';
import { openConflicts, openSuspects, postCompensation, repairLedgerTotal } from '../backend/src/core/sync/conflicts';
import { displayDeviceCode } from '../shared/deviceCode';
import { pendingChanges } from '../backend/src/core/database/changeLog';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-ledger-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const openDb = (n: string) => { const o = openDatabase({ path: path.join(tmp, n), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return o; };
const A = openDb('a.db'); const B = openDb('b.db');
const a = new NodeADb(A.db); const b = new NodeADb(B.db);
const PAID_AT = '2026-12-13T10:00:00.000Z';
const count = (db: Database.Database, sql: string) => (db.prepare(sql).get() as { n: number }).n;
const pay = (db: Database.Database, repairId: number, amount = 20000, at = PAID_AT) => {
  db.prepare('INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (?,?,?)').run(repairId, amount, at);
  db.prepare("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (?,'repair_collection','repair',?,?)").run(amount, repairId, at);
};
const newRepair = (db: Database.Database, number: number, code: string, total = 20000) =>
  db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (?,?,?,1,?,?,'in_repair')")
    .run(number, code, number, total, total);

// ---- each device takes its own repair #1, then the phone's reaches the computer -----------------------------------
A.db.prepare("INSERT INTO customers (name) VALUES ('محمد')").run();
B.db.prepare("INSERT INTO customers (name) VALUES ('محمد')").run();
newRepair(A.db, 1, 'DV-0001');
newRepair(B.db, 1, 'DV-0001', 15000);
const toB = await applyMergeBundle(b, await bundleFrom(a, 'phone'));
const onB = B.db.prepare('SELECT id, repair_number, device_code, code_number FROM repairs ORDER BY id').all() as
  { id: number; repair_number: number; device_code: string; code_number: number }[];
check('the phone repair arrives as a second row on the computer', (toB.inserted.repairs ?? 0) === 1 && onB.length === 2, JSON.stringify(toB.inserted));
check('two rows numbering from 1 do not collide in storage', new Set(onB.map((r) => r.device_code)).size === 2 && new Set(onB.map((r) => r.repair_number)).size === 2, JSON.stringify(onB));
check('the row the computer recorded keeps its own number untouched', onB[0]!.device_code === 'DV-0001' && onB[0]!.code_number === 1);
check('the arriving row keeps the number printed on its sticker', onB[1]!.code_number === 1);
B.db.prepare("UPDATE repairs SET code_prefix = 'MB' WHERE id = 1").run();
B.db.prepare("UPDATE repairs SET code_prefix = 'PC' WHERE id = 2").run();
const shownOnB = B.db.prepare('SELECT id, device_code, code_prefix, code_number FROM repairs ORDER BY id').all() as
  { id: number; device_code: string; code_prefix: string | null; code_number: number }[];
check('each repair still shows the code its own shop wrote on the sticker', shownOnB.map((r) => displayDeviceCode(r.device_code, r.code_prefix, r.code_number)).join(',') === 'MB-0001,PC-0001', shownOnB.map((r) => displayDeviceCode(r.device_code, r.code_prefix, r.code_number)).join(','));

// ---- the same payment typed by hand on both devices: identical amount, identical time, different uids ------------
const phoneRepairOnB = onB[1]!.id;
pay(A.db, 1);
pay(B.db, phoneRepairOnB);
const back = await applyMergeBundle(a, await bundleFrom(b, 'computer'));
check('identical movements both land: dedupe is by uid only, never by amount/time',
  (back.deduped.repair_payments ?? 0) === 0 && count(A.db, 'SELECT count(*) AS n FROM repair_payments') === 2,
  JSON.stringify(back.deduped));
check('and so does its identical cash row', count(A.db, 'SELECT count(*) AS n FROM capital_transactions') === 2);
check('the repair shows both payments', count(A.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM repair_payments') === 40000);
check('the repair that came back mapped onto the one already here instead of a copy', count(A.db, 'SELECT count(*) AS n FROM repairs') === 2);
// An identical-timestamp pair is exactly the pair he should be warned might be one payment typed twice:
// both count, and a suspect note says so (the near-identical pair already gets one).
const suspects = await openSuspects(a);
check('an identical-timestamp pair raises a suspect note while both count',
  suspects.some((x) => x.amount === 20000 && x.aAt === PAID_AT && x.bAt === PAID_AT),
  JSON.stringify(suspects.map((x) => [x.amount, x.aAt, x.bAt])));

// re-delivering the same bundle (same uids) lands nothing twice
const redelivered = await applyMergeBundle(a, await bundleFrom(b, 'computer'));
check('the same movements re-delivered land once only',
  Object.values(redelivered.inserted).reduce((x, n) => x + n, 0) === 0
  && count(A.db, 'SELECT count(*) AS n FROM repair_payments') === 2);

// ---- a genuinely different payment on the other device lands immediately, question or not -----------------------
pay(B.db, phoneRepairOnB, 5000, '2026-12-13T12:30:00.000Z');
await applyMergeBundle(a, await bundleFrom(b, 'computer'));
check('a different payment of the same repair is kept as its own row', count(A.db, 'SELECT count(*) AS n FROM repair_payments') === 3);
check('the payments add up', count(A.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM repair_payments') === 45000);
check('no owner question was raised by any of it', (await openConflicts(a)).length === 0);

// ---- the ledger total for a repair, and the compensating entry he can post ---------------------------------------
// A wrong movement is corrected by a reversing movement, never by erasing history.
const localRepair = 1;
const before = await repairLedgerTotal(a, { repairId: localRepair, book: 'capital' });
check('the capital book matches the payments entered for that repair', before === 45000, String(before));
const comp = await postCompensation(a, { repairId: localRepair, book: 'capital', amount: -5000, note: 'تصحيح' });
check('the compensating entry is written as an adjustment', (A.db.prepare('SELECT kind, ref_type, ref_id FROM capital_transactions WHERE id = ?').get(comp.id) as { kind: string; ref_type: string; ref_id: number }).kind === 'adjustment');
check('it brings the book to the corrected total', (await repairLedgerTotal(a, { repairId: localRepair, book: 'capital' })) === 40000);
check('it is a local change and therefore journaled, so the other device hears about it', (await pendingChanges(a)).some((e) => e.tbl === 'capital_transactions' && e.op === 'insert'));
let bad = '';
try { await postCompensation(a, { repairId: localRepair, book: 'capital', amount: 0, note: '' }); } catch (e) { bad = String((e as Error).message); }
check('a zero adjustment is refused', bad === 'BAD_AMOUNT');

// ---- gate 1: applying the same bundle again changes none of it ----------------------------------------------------
const again = await applyMergeBundle(a, await bundleFrom(b, 'computer'));
check('re-applying changes nothing', Object.values(again.inserted).reduce((x, n) => x + n, 0) === 0, JSON.stringify(again.inserted));
check('the payments are still three rows', count(A.db, 'SELECT count(*) AS n FROM repair_payments') === 3);
check('the corrected total survives', (await repairLedgerTotal(a, { repairId: localRepair, book: 'capital' })) === 40000);
check('the adjustment comes back to the computer as its own row, not as a duplicate payment', (await applyMergeBundle(b, await bundleFrom(a, 'phone'))) && count(B.db, "SELECT count(*) AS n FROM capital_transactions WHERE kind = 'adjustment'") === 1);

// ---- different-field edits on a repair both apply; storage codes never collide -------------------------------------
const target = A.db.prepare('SELECT id, device_code, code_number FROM repairs WHERE id = 2').get() as { id: number; device_code: string; code_number: number };
B.db.prepare("UPDATE repairs SET labor_cost = 31000, total = 31000 WHERE id = 1").run();
A.db.prepare("UPDATE repairs SET notes = 'على الموبايل' WHERE id = 2").run();
await applyMergeBundle(a, await bundleFrom(b, 'computer'));
const after = A.db.prepare('SELECT device_code, code_number, notes, labor_cost FROM repairs WHERE id = ?').get(target.id) as { device_code: string; code_number: number; notes: string; labor_cost: number };
check('different-field edits both apply with no question',
  after.notes === 'على الموبايل' && after.labor_cost === 31000 && (await openConflicts(a)).length === 0, JSON.stringify(after));
check('it keeps its own storage code', after.device_code === target.device_code && after.code_number === target.code_number, JSON.stringify({ target, after }));

// ---- a ledger rewrite arriving by sync is review-logged and changes nothing ----------------------------------------
const payRow = A.db.prepare('SELECT * FROM repair_payments ORDER BY id LIMIT 1').get() as Record<string, unknown>;
const uidRow = A.db.prepare("SELECT uid FROM sync_uid WHERE tbl = 'repair_payments' AND local_id = ?").get(payRow.id) as { uid: string } | undefined;
const rewrite = await applyMergeBundle(a, { from: 'computer', rows: { repair_payments: [{ ...payRow, amount: 99999, __uid: uidRow?.uid }] } } as never);
check('a ledger rewrite changes nothing and is review-logged',
  count(A.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM repair_payments') === 45000
  && (rewrite.reviewed ?? 0) >= 1
  && (await openReview(a)).some((e) => e.tbl === 'repair_payments' && e.reason === 'ledger-rewrite'),
  JSON.stringify({ reviewed: rewrite.reviewed }));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
