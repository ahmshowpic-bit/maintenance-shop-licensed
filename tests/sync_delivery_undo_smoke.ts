/**
 * A delivery taken back on one device must stop being counted on the other. His phone showed one more delivered repair
 * than the computer: the undo never travelled, because a delivery was protected against every arriving row.
 *
 * The rule now: an undo arriving as an ordinary CHANGE from the peer applies (both devices count the same); a restored
 * snapshot or an older generation still never undoes a newer delivery on the live device, and when it is refused he is
 * told in a sentence, not a silent log line.
 *
 * It also proves the frozen-delivery trigger: a statement that rewrites delivered_at to a different time aborts, and
 * the status change in the same statement is rolled back with it — which is why the merge must never issue one.
 * Run from the repo root: node --import tsx tests/sync_delivery_undo_smoke.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { applyMergeBundle, MERGE_ORDER, type MergeBundle } from '../backend/src/core/sync/merge';
import { openReports } from '../backend/src/core/sync/conflicts';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-undo-'));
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
PHONE.db.prepare("INSERT INTO repairs (repair_number, device_code, customer_id, labor_cost, total, status) VALUES (1,'DV-0001',1,20000,20000,'in_repair')").run();
await applyMergeBundle(pc, dump(PHONE.db, 'phone'));
const id = (PC.db.prepare("SELECT id FROM repairs WHERE device_code = 'DV-0001'").get() as { id: number }).id;
const uid = (PC.db.prepare("SELECT uid FROM sync_uid WHERE tbl = 'repairs' AND local_id = ?").get(id) as { uid: string }).uid;
const rowOf = (db: Database.Database) => db.prepare('SELECT status, delivered_at FROM repairs WHERE device_code = ?').get('DV-0001') as { status: string; delivered_at: string | null };
const deliveredCount = (db: Database.Database) => (db.prepare("SELECT COUNT(*) AS n FROM repairs WHERE status = 'delivered' AND deleted_at IS NULL").get() as { n: number }).n;
const event = (row: Record<string, unknown>, seq: number, changeId: string | null): MergeBundle => ({
  from: 'phone',
  rows: { repairs: [{ ...row, __uid: uid, __author: 'phone', __seq: seq, __changed: ['status', 'delivered_at'],
    __changeId: changeId ?? undefined }] },
});

// ── 1. the delivery travels, then the undo travels ──────────────────────────────────────────────────────────────────
PHONE.db.prepare("UPDATE repairs SET status = 'delivered' WHERE id = 1").run();          // the trigger stamps delivered_at
await applyMergeBundle(pc, event(PHONE.db.prepare('SELECT * FROM repairs WHERE id = 1').get() as Record<string, unknown>, 70, 'chg-deliver'));
check('the delivery lands on the computer', rowOf(PC.db).status === 'delivered' && !!rowOf(PC.db).delivered_at, JSON.stringify(rowOf(PC.db)));
check('both devices count it', deliveredCount(PHONE.db) === deliveredCount(PC.db), `${deliveredCount(PHONE.db)} vs ${deliveredCount(PC.db)}`);

PHONE.db.prepare("UPDATE repairs SET status = 'ready', delivered_at = NULL WHERE id = 1").run();   // taken back on the phone
await applyMergeBundle(pc, event(PHONE.db.prepare('SELECT * FROM repairs WHERE id = 1').get() as Record<string, unknown>, 71, 'chg-undo'));
check('the undo travels: the computer no longer counts it as delivered', rowOf(PC.db).status === 'ready' && rowOf(PC.db).delivered_at === null, JSON.stringify(rowOf(PC.db)));
check('and the two devices agree', deliveredCount(PHONE.db) === deliveredCount(PC.db), `${deliveredCount(PHONE.db)} vs ${deliveredCount(PC.db)}`);

// ── 2. a restored snapshot must still never undo a newer delivery ───────────────────────────────────────────────────
PC.db.prepare("UPDATE repairs SET status = 'delivered' WHERE id = ?").run(id);
const newer = rowOf(PC.db);
const stale = { ...(PHONE.db.prepare('SELECT * FROM repairs WHERE id = 1').get() as Record<string, unknown>) };  // says ready, no change id
await applyMergeBundle(pc, { from: 'phone', rows: { repairs: [{ ...stale, __uid: uid, __author: 'phone', __seq: 72, __changed: ['status', 'delivered_at'] }] } });
check('a restored snapshot does not undo the newer delivery here', rowOf(PC.db).status === 'delivered' && rowOf(PC.db).delivered_at === newer.delivered_at,
  JSON.stringify(rowOf(PC.db)));
const reports = await openReports(pc);
check('and he is told in a sentence, not a silent log line', reports.some((r) => r.tbl === 'repairs' && /التسليم المسجل هنا محفوظ/.test(r.detail ?? '')),
  JSON.stringify(reports.map((r) => r.detail)));

// ── 3. the frozen-delivery trigger: proven, not assumed ─────────────────────────────────────────────────────────────
let threw = '';
try {
  PC.db.prepare("UPDATE repairs SET status = 'ready', delivered_at = '1999-01-01T00:00:00.000Z' WHERE id = ?").run(id);
} catch (e) { threw = e instanceof Error ? e.message : String(e); }
check('rewriting delivered_at to a different time aborts', /immutable/.test(threw), threw);
check('and the status change in the same statement was rolled back with it', rowOf(PC.db).status === 'delivered', JSON.stringify(rowOf(PC.db)));
// clearing it is what an undo does, and it must be allowed
PC.db.prepare("UPDATE repairs SET status = 'ready', delivered_at = NULL WHERE id = ?").run(id);
check('clearing it (an undo) is allowed', rowOf(PC.db).status === 'ready' && rowOf(PC.db).delivered_at === null, JSON.stringify(rowOf(PC.db)));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
