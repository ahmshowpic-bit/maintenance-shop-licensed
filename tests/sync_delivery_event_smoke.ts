/**
 * The 28th delivered repair never reached the computer. A delivery is an EVENT, not a value to choose between, so it
 * must land whatever else is in dispute on that row or on its parent. This proof is the acceptance test for that:
 *   1. a repair delivered on the phone while its note and its price are in conflict arrives on the computer as
 *      delivered, with only the two disputed fields waiting for his answer;
 *   2. a delivered repair lands even when the customer row it points at has an open question.
 * Run from the repo root: node --import tsx tests/sync_delivery_event_smoke.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { applyMergeBundle, fileChangedHere, MERGE_ORDER, type MergeBundle } from '../backend/src/core/sync/merge';
import { openConflicts, openConflictCount } from '../backend/src/core/sync/conflicts';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-delivery-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const openDb = (n: string) => { const o = openDatabase({ path: path.join(tmp, n), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return o; };
const dump = (db: Database.Database, from: string): MergeBundle => {
  const rows: MergeBundle['rows'] = {};
  for (const t of MERGE_ORDER) rows[t] = db.prepare(`SELECT * FROM ${t}`).all() as Record<string, unknown>[];
  return { from, rows };
};

const PHONE = openDb('phone.db'); const PC = openDb('pc.db');
const phone = new NodeADb(PHONE.db); const pc = new NodeADb(PC.db);
PHONE.db.prepare("INSERT INTO customers (name) VALUES ('عميل')").run();
PHONE.db.prepare("INSERT INTO repairs (repair_number, device_code, customer_id, labor_cost, total, status, notes) VALUES (1,'DV-0001',1,20000,20000,'in_repair','الأول')").run();
await applyMergeBundle(pc, dump(PHONE.db, 'phone'));   // the row exists on both, agreed
const repairId = (PC.db.prepare("SELECT id FROM repairs WHERE device_code = 'DV-0001'").get() as { id: number }).id;
const uid = (PC.db.prepare("SELECT uid FROM sync_uid WHERE tbl = 'repairs' AND local_id = ?").get(repairId) as { uid: string }).uid;

// ── 1. both devices change the note AND the price; then the phone delivers ──────────────────────────────────────────
PC.db.prepare("UPDATE repairs SET notes = 'ملاحظة الكمبيوتر', labor_cost = 30000, total = 30000 WHERE id = ?").run(repairId);
PHONE.db.prepare("UPDATE repairs SET notes = 'ملاحظة الموبايل', labor_cost = 25000, total = 25000, status = 'delivered', delivered_at = '2026-12-20T12:00:00.000Z' WHERE id = 1").run();
const phoneRow = PHONE.db.prepare('SELECT * FROM repairs WHERE id = 1').get() as Record<string, unknown>;
const out = await applyMergeBundle(pc, {
  from: 'phone',
  rows: { repairs: [{ ...phoneRow, __uid: uid, __author: 'phone', __seq: 40,
    __changed: ['notes', 'labor_cost', 'total', 'status', 'delivered_at'],
    __base: { fields: { notes: 'الأول', labor_cost: 20000, total: 20000, status: 'in_repair', delivered_at: null }, deleted: false } }] },
});
const after = PC.db.prepare('SELECT status, delivered_at, labor_cost, notes FROM repairs WHERE id = ?').get(repairId) as { status: string; delivered_at: string | null; labor_cost: number; notes: string };
check('the delivered repair lands on the computer', after.status === 'delivered' && after.delivered_at === '2026-12-20T12:00:00.000Z',
  JSON.stringify(after));
check('his own price and note are still his, not replaced', after.labor_cost === 30000 && after.notes === 'ملاحظة الكمبيوتر', JSON.stringify(after));
const q = (await openConflicts(pc))[0];
const cols = (q?.fields ?? []).map((f) => f.column).sort().join(',');
check('only the disputed fields wait for his answer', !!q && cols.includes('labor_cost') && cols.includes('notes') && !cols.includes('delivered_at') && !cols.includes('status'), cols);
check('and the merge says it wrote the row, not that it dropped it', (out.updated.repairs ?? 0) === 1, JSON.stringify(out.updated));

// ── 2. a delivered repair lands even when its customer is in question ────────────────────────────────────────────────
const custId = (PC.db.prepare("SELECT id FROM customers WHERE name = 'عميل'").get() as { id: number }).id;
await fileChangedHere(pc, { tbl: 'customers', remoteId: 1, localId: custId, peer: 'phone', local: { id: custId, name: 'عميل', phone: 'من هنا' }, remote: { id: 1, name: 'عميل', phone: 'من هناك' } });
check('the customer row has an open question', (await openConflictCount(pc)) >= 1);
PHONE.db.prepare("INSERT INTO repairs (repair_number, device_code, customer_id, labor_cost, total, status, delivered_at, notes) VALUES (2,'DV-0002',1,15000,15000,'delivered','2026-12-20T13:00:00.000Z','تانية')").run();
const second = await applyMergeBundle(pc, dump(PHONE.db, 'phone'));
const landed = PC.db.prepare("SELECT status, delivered_at FROM repairs WHERE device_code = 'DV-0002'").get() as { status: string; delivered_at: string | null } | undefined;
check('the second delivered repair lands although its customer is in question', !!landed && landed.status === 'delivered',
  JSON.stringify({ landed: landed ?? null, deferred: second.deferred ?? [] }));
check('and it was not parked as waiting for the parent', (second.deferred ?? []).length === 0 && (second.waiting ?? []).length === 0,
  JSON.stringify({ deferred: second.deferred ?? [], waiting: second.waiting ?? [] }));

// ── 3. a stale mapping must never write the wrong row ───────────────────────────────────────────────────────────────
// After a restore the phone's journal restarts and a remote row id can name a different record. The merge compares the
// mapping's uid with the arriving uid and drops the stale translation instead of folding the new row into the old one.
{
  const victim = (PC.db.prepare("SELECT id FROM repairs WHERE device_code = 'DV-0001'").get() as { id: number }).id;
  const before = PC.db.prepare('SELECT notes FROM repairs WHERE id = ?').get(victim) as { notes: string };
  PC.db.prepare("DELETE FROM id_map WHERE tbl = 'repairs' AND (remote_id = 900 OR local_id = ?)").run(victim);
  PC.db.prepare("INSERT INTO id_map (tbl, remote_id, local_id) VALUES ('repairs', 900, ?)").run(victim);   // stale: points at DV-0001
  const fresh = { id: 900, repair_number: 77, device_code: 'DV-0077', customer_id: 1, labor_cost: 1000, total: 1000, status: 'in_repair', notes: 'صف جديد' };
  const out3 = await applyMergeBundle(pc, { from: 'phone', rows: { repairs: [{ ...fresh, __uid: 'uid-dv-0077', __author: 'phone', __seq: 60, __changed: ['notes'], __base: { fields: { notes: null }, deleted: false } }] } });
  const landedRow = PC.db.prepare("SELECT id, notes FROM repairs WHERE device_code = 'DV-0077'").get() as { id: number; notes: string } | undefined;
  const afterVictim = PC.db.prepare('SELECT notes FROM repairs WHERE id = ?').get(victim) as { notes: string };
  check('a new row under a stale mapping is inserted, not folded into the old one', !!landedRow && landedRow.id !== victim,
    JSON.stringify({ landed: landedRow ?? null, inserted: out3.inserted.repairs ?? 0 }));
  check('and the row the stale mapping pointed at is untouched', afterVictim.notes === before.notes, `${before.notes} -> ${afterVictim.notes}`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
