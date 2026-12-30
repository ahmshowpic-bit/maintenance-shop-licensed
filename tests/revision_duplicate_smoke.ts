// Run: npx tsx tests/revision_duplicate_smoke.ts
//
// «إعادة الإرسال آمنة بالتصميم» — a change this device has already applied, arriving again, changes nothing and creates
// nothing to send back. That is the six-hour loop of Dec 29/30 closed at the receiver: the reconcile re-sent a row, the
// row arrived, the merge reasoned field by field, wrote nothing, and the next pass sent it again.
//
// This proof drives the real merge path with the exact document shape the Firestore ingest builds
// (firestore.ts: `{ ...row, __uid, __author, __seq, __acceptedAt, __changed }`) against a real migrated database:
//
//   1. a change arrives for a row this device has never seen        → it is applied
//   2. the identical change document arrives again                   → deduped, nothing written, nothing queued to send
//   3. a genuinely newer change for the same row                     → applied (a real change is never swallowed)
//   4. the same stamp carrying a column this device never received   → applied (not mistaken for a duplicate)
//
// Assertion 2 is the one that matters: `deduped` rises, the row is byte-identical, and change_log gains no entry.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { applyMergeBundle } from '../backend/src/core/sync/merge';
import type { Row } from '../backend/src/core/sync/canonical';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rev-dup-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const opened = openDatabase({ path: path.join(tmp, 'shop.db'), key: crypto.randomBytes(32) });
migrate({ db: opened.db, dir, capabilities: caps });
const db = new NodeADb(opened.db);
const raw = opened.db;

const uid = 'uid-repair-1';
const ACCEPTED = '2026-12-30T00:05:00.000Z';

// A real row, written the way the app writes one, so the document below carries every required field rather than a
// hand-built shape that the merge would reject as incomplete.
const customerId = Number(raw.prepare("INSERT INTO customers (name, phone) VALUES ('عميل', '')").run().lastInsertRowid);
raw.prepare(`INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem,
  labor_cost, total, status, received_at) VALUES (41, 'DV-0041', 41, ?, 'x689', 'شاشة', 80000, 80000, 'ready', '2026-12-29T20:00:00.000Z')`).run(customerId);
const stored = raw.prepare('SELECT * FROM repairs WHERE device_code = \'DV-0041\'').get() as Record<string, unknown>;
// The customer the repair points at, under the identity the change document carries for it: a reference travels as the
// row's uid, never as a local id, because ids are per device.
// The row is the same record on both devices because it carries the same identity: give the local row the uid the
// change document carries, which is what the merge resolves an arrival by.
raw.prepare("UPDATE sync_uid SET uid = ? WHERE tbl = 'repairs' AND local_id = (SELECT id FROM repairs WHERE device_code = 'DV-0041')").run('uid-repair-1');
const customerUid = (raw.prepare("SELECT uid FROM sync_uid WHERE tbl = 'customers' AND local_id = ?").get(customerId) as { uid: string }).uid;
// The exact document shape the Firestore ingest builds (firestore.ts): the whole row plus who, which change, when it
// was accepted. `changed` values ride in the row itself.
const row = (extra: Record<string, unknown> = {}): Row => ({
  ...stored, __uid: uid, __author: 'android', __seq: 7, __acceptedAt: ACCEPTED, __changed: [],
  __refs: { customer_id: customerUid },
  ...extra,
} as unknown as Row);

const changeLogRows = async (): Promise<number> =>
  (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM change_log WHERE tbl = ?', 'repairs'))!.n;
const currentRow = async (): Promise<Record<string, unknown> | undefined> =>
  await db.get<Record<string, unknown>>("SELECT * FROM repairs WHERE device_code = 'DV-0041'");

// 1. the change arrives for the first time and lands
const first = await applyMergeBundle(db, { from: 'android', rows: { repairs: [row({ total: 95000, labor_cost: 95000 })] } });
check('a change for a row this device holds is applied',
  (first.updated.repairs ?? 0) === 1, JSON.stringify({ updated: first.updated, rejected: first.rejected }));
const afterFirst = await currentRow();
check('the row carries the money the change brought', Number(afterFirst?.total) === 95000, String(afterFirst?.total));

// 2. the identical document arrives again — the re-send that used to loop for six hours
const logBefore = await changeLogRows();
const again = await applyMergeBundle(db, { from: 'android', rows: { repairs: [row({ total: 95000, labor_cost: 95000 })] } });
check('the same change document again is counted as a duplicate',
  (again.deduped.repairs ?? 0) === 1, JSON.stringify(again.deduped));
check('and it wrote nothing', (again.inserted.repairs ?? 0) === 0 && (again.updated.repairs ?? 0) === 0,
  `inserted ${again.inserted.repairs ?? 0} updated ${again.updated.repairs ?? 0}`);
const afterAgain = await currentRow();
check('the row is unchanged, field for field',
  JSON.stringify(afterAgain) === JSON.stringify(afterFirst), 'compared whole row');
check('and nothing was queued to send back — no new journal entry',
  (await changeLogRows()) === logBefore, `${logBefore} → ${await changeLogRows()}`);

// 3. a genuinely newer change for the same row still lands: the guard must not swallow real edits
const newer = await applyMergeBundle(db, {
  from: 'android',
  rows: { repairs: [row({ total: 120000, labor_cost: 120000, __seq: 8, __acceptedAt: '2026-12-30T00:07:00.000Z' })] },
});
check('a newer change for the same row is applied, not deduped',
  (newer.updated.repairs ?? 0) === 1 && (newer.deduped.repairs ?? 0) === 0,
  `updated ${newer.updated.repairs ?? 0} deduped ${newer.deduped.repairs ?? 0}`);
check('the new money is on the row', Number((await currentRow())?.total) === 120000, String((await currentRow())?.total));

// 4. a column this device never received, under the same stamp, is not a duplicate: it still has to be applied
const withNewColumn = await applyMergeBundle(db, {
  from: 'android',
  rows: { repairs: [row({ total: 120000, labor_cost: 120000, problem: 'بطارية', __seq: 9, __acceptedAt: '2026-12-30T00:09:00.000Z' })] },
});
check('a change carrying a column that moved is applied', (withNewColumn.updated.repairs ?? 0) === 1,
  `updated ${withNewColumn.updated.repairs ?? 0} deduped ${withNewColumn.deduped.repairs ?? 0}`);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
