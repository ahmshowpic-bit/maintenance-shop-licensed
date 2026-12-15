/**
 * Ledger rows are events: the same one entered on both devices counts once, a genuinely different one is kept, and the
 * owner can post a compensating entry that is itself synced back.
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
import { applyMergeBundle, bundleFrom } from '../backend/src/core/sync/merge';
import { openConflicts, postCompensation, repairLedgerTotal, resolveConflict } from '../backend/src/core/sync/conflicts';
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

// ---- the same payment typed by hand on both devices ---------------------------------------------------------------
const phoneRepairOnB = onB[1]!.id;
pay(A.db, 1);
pay(B.db, phoneRepairOnB);
const back = await applyMergeBundle(a, await bundleFrom(b, 'computer'));
check('the same payment typed on both devices was recognised as one event', (back.deduped.repair_payments ?? 0) === 1 && count(A.db, 'SELECT count(*) AS n FROM repair_payments') === 1, JSON.stringify(back.deduped));
check('and so was its cash row', (back.deduped.capital_transactions ?? 0) === 1 && count(A.db, 'SELECT count(*) AS n FROM capital_transactions') === 1);
check('the repair did not end up paid twice', count(A.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM repair_payments') === 20000);
check('the repair that came back mapped onto the one already here instead of a copy', count(A.db, 'SELECT count(*) AS n FROM repairs') === 2);

// ---- a genuinely different payment on the other device is a second real payment ---------------------------------
pay(B.db, phoneRepairOnB, 5000, '2026-12-13T12:30:00.000Z');
const second = await applyMergeBundle(a, await bundleFrom(b, 'computer'));
// that repair is under a question here, so the money waits with it rather than landing on a repair that has not settled
// (DV-0167: a payment landing on a held repair made the card say «nothing left to pay» about one still in الصيانة)
check('a payment for a repair still waiting on his answer waits with it', second.deferred.some((d) => d.tbl === 'repair_payments')
  && count(A.db, 'SELECT count(*) AS n FROM repair_payments') === 1, JSON.stringify(second.deferred));
const waiting = (await openConflicts(a)).find((c) => c.tbl === 'repairs' && c.localId === 1);
check('the question it waits on is on the card', !!waiting, waiting ? `#${waiting.id} ${waiting.reason}` : 'none');
if (waiting) await resolveConflict(a, waiting.id, 'local');
check('a different payment of the same repair is kept as its own row', count(A.db, 'SELECT count(*) AS n FROM repair_payments') === 2);
check('the two payments add up', count(A.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM repair_payments') === 25000);

// ---- the ledger total for a repair, and the compensating entry he can post ---------------------------------------
const localRepair = 1;
const before = await repairLedgerTotal(a, { repairId: localRepair, book: 'capital' });
check('the capital book matches the payments entered for that repair', before === 25000, String(before));
const comp = await postCompensation(a, { repairId: localRepair, book: 'capital', amount: -5000, note: 'تصحيح' });
check('the compensating entry is written as an adjustment', (A.db.prepare('SELECT kind, ref_type, ref_id FROM capital_transactions WHERE id = ?').get(comp.id) as { kind: string; ref_type: string; ref_id: number }).kind === 'adjustment');
check('it brings the book to the corrected total', (await repairLedgerTotal(a, { repairId: localRepair, book: 'capital' })) === 20000);
check('it is a local change and therefore journaled, so the other device hears about it', (await pendingChanges(a)).some((e) => e.tbl === 'capital_transactions' && e.op === 'insert'));
let bad = '';
try { await postCompensation(a, { repairId: localRepair, book: 'capital', amount: 0, note: '' }); } catch (e) { bad = String((e as Error).message); }
check('a zero adjustment is refused', bad === 'BAD_AMOUNT');

// ---- gate 1: applying the same bundle again changes none of it ----------------------------------------------------
const again = await applyMergeBundle(a, await bundleFrom(b, 'computer'));
check('re-applying changes nothing', Object.values(again.inserted).reduce((s, n) => s + n, 0) === 0, JSON.stringify(again.inserted));
check('the payments are still two rows', count(A.db, 'SELECT count(*) AS n FROM repair_payments') === 2);
check('the corrected total survives', (await repairLedgerTotal(a, { repairId: localRepair, book: 'capital' })) === 20000);
check('the adjustment comes back to the computer as its own row, not as a duplicate payment', (await applyMergeBundle(b, await bundleFrom(a, 'phone'))) && count(B.db, "SELECT count(*) AS n FROM capital_transactions WHERE kind = 'adjustment'") === 1);

// ---- taking the computer's version of a repair must not collide on the number this device owns -------------------
const target = A.db.prepare('SELECT id, device_code, code_number FROM repairs WHERE id = 2').get() as { id: number; device_code: string; code_number: number };
B.db.prepare("UPDATE repairs SET labor_cost = 31000, total = 31000 WHERE id = 1").run();
A.db.prepare("UPDATE repairs SET notes = 'على الموبايل' WHERE id = 2").run();
await applyMergeBundle(a, await bundleFrom(b, 'computer'));
const q = (await openConflicts(a)).find((x) => x.tbl === 'repairs' && x.localId === target.id);
check('a two-sided edit on a repair waits as a question', !!q, JSON.stringify((await openConflicts(a)).map((x) => [x.tbl, x.localId])));
let took = '';
try { if (q) await resolveConflict(a, q.id, 'remote'); } catch (e) { took = String((e as Error).message); }
check('taking the computer version does not collide on the number this device owns', took === '', took);
const after = A.db.prepare('SELECT device_code, code_number, notes FROM repairs WHERE id = ?').get(target.id) as { device_code: string; code_number: number; notes: string };
check('it keeps its own storage code and takes the version he chose', after.device_code === target.device_code && after.code_number === target.code_number && after.notes !== 'على الموبايل', JSON.stringify({ target, after }));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
