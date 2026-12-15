// Run: npx tsx tests/sync_contained_change_smoke.ts — the ordinary case that used to become a question.
// The phone edits a repair and the computer reads that edit; the computer then delivers it and takes the money. The
// version coming back to the phone already carries the phone's own edit, so nothing of the phone's can be lost by taking
// it: it is applied, not asked about. That is what turns tonight's whole class of case into a non-event.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { syncOnce, memoryStore } from '../backend/src/core/sync/transport';
import { openConflicts } from '../backend/src/core/sync/conflicts';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'contained-change-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const open = (name: string) => { const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return { db: o.db, adb: new NodeADb(o.db) }; };

const ph = open('ph.db'); const pc = open('pc.db');
const store = memoryStore();
const phone = () => syncOnce(ph.adb, { device: 'android', peer: 'pc', store });
const computer = () => syncOnce(pc.adb, { device: 'pc', peer: 'android', store });
const shape = (db: typeof ph.db) => {
  const r = db.prepare('SELECT status, delivered_at, notes FROM repairs WHERE id = 1').get() as { status: string; delivered_at: string | null; notes: string | null };
  const f = db.prepare('SELECT remaining FROM v_repair_financials WHERE repair_id = 1').get() as { remaining: number } | undefined;
  const pays = (db.prepare('SELECT COUNT(*) AS n FROM repair_payments WHERE repair_id = 1 AND deleted_at IS NULL').get() as { n: number }).n;
  return { status: r.status, deliveredAt: r.delivered_at, notes: r.notes, remaining: f ? f.remaining : null, pays };
};

ph.db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد مصطفى','01111245387')").run();
ph.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at) VALUES (167,'DV-0167',167,1,'X626B','بطارية',75000,75000,'in_repair','2026-12-14T09:00:00.000Z')").run();
await phone(); await computer();

// the phone edits the note and publishes it; the computer reads it, so the computer's copy now carries the phone's edit
ph.db.prepare("UPDATE repairs SET notes = 'اتصل قبل الظهر' WHERE id = 1").run();
await phone();
const read = await computer();
check('the computer takes the phone\'s edit', shape(pc.db).notes === 'اتصل قبل الظهر', `pc notes=${JSON.stringify(shape(pc.db).notes)} applied=${JSON.stringify(read.applied?.updated)}`);

// now the computer delivers it and takes the money, on top of the phone's edit
pc.db.prepare("UPDATE repairs SET status = 'delivered' WHERE id = 1").run();
pc.db.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1, 75000, '2026-12-16T20:00:00.000Z')").run();
await computer();
const took = await phone();
const now = shape(ph.db);
check('the phone takes the delivery without asking, because its own edit is already in it', now.status === 'delivered' && (took.applied?.conflicts.length ?? 0) === 0,
  `phone=${now.status} questions=${took.applied?.conflicts.length ?? 0} applied=${JSON.stringify(took.applied?.updated)}`);
check('the phone keeps the note it typed', now.notes === 'اتصل قبل الظهر', JSON.stringify(now.notes));
check('with the money once and nothing left to pay', now.pays === 1 && now.remaining === 0, JSON.stringify(now));
check('and no question is left on its card', (await openConflicts(ph.adb)).length === 0, `${(await openConflicts(ph.adb)).length}`);

// the computer, in turn, is not asked about the phone's confirmed version coming back
await phone(); await computer(); await phone();
check('further exchanges settle with no question on either side', (await openConflicts(ph.adb)).length === 0 && (await openConflicts(pc.adb)).length === 0
  && shape(ph.db).status === 'delivered' && shape(pc.db).status === 'delivered');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
