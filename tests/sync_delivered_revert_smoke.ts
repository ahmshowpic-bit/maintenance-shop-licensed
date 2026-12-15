// Run: npx tsx tests/sync_delivered_revert_smoke.ts — can a repair that was delivered come back into the workshop?
// His report: he delivered DV-0167 to the customer, the money was collected, and the repair appeared under الصيانة with
// no المتبقي line. What is proven here: the delivery is never reverted. The device that has its OWN unsent change to that
// same repair asks a question instead of choosing, and one answer settles it. What the question costs is measured too:
// taking the other device's version drops the note typed here, because the choice is whole-row rather than per-column.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { syncOnce, memoryStore } from '../backend/src/core/sync/transport';
import { openConflicts, resolveConflict } from '../backend/src/core/sync/conflicts';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'delivered-revert-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const open = (name: string) => { const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return { db: o.db, adb: new NodeADb(o.db) }; };

const ph = open('ph.db'); const pc = open('pc.db');
const store = memoryStore();
const phone = () => syncOnce(ph.adb, { device: 'android', peer: 'pc', store });
const computer = () => syncOnce(pc.adb, { device: 'pc', peer: 'android', store });
const status = (side: { db: { prepare: (s: string) => { get: () => unknown } } }): string => (side.db.prepare('SELECT status FROM repairs WHERE id = 1').get() as { status: string }).status;
const deliveredAt = (side: { db: { prepare: (s: string) => { get: () => unknown } } }): string | null => (side.db.prepare('SELECT delivered_at FROM repairs WHERE id = 1').get() as { delivered_at: string | null }).delivered_at;

// the repair exists on both devices
ph.db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد مصطفى','01111245387')").run();
ph.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at) VALUES (167,'DV-0167',167,1,'X626B','بطارية',75000,75000,'in_repair','2026-12-14T09:00:00.000Z')").run();
await phone(); await computer();
check('the repair is on both devices', status(ph) === 'in_repair' && status(pc) === 'in_repair', `phone=${status(ph)} pc=${status(pc)}`);

// the computer edits the repair and publishes it; the phone has NOT read that packet yet
pc.db.prepare("UPDATE repairs SET notes = 'اتصل قبل الظهر' WHERE id = 1").run();
const pcSent = await computer();
check('the computer leaves its own packet in the folder', (pcSent.packet?.throughSeq ?? 0) > 0, `throughSeq=${pcSent.packet?.throughSeq}`);

// the phone delivers it: the customer takes the device and pays the rest
ph.db.prepare("UPDATE repairs SET status = 'delivered' WHERE id = 1").run();
ph.db.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1, 75000, '2026-12-15T20:00:00.000Z')").run();
const phSent = await phone();
check('the phone publishes the delivery', phSent.sent > 0 && status(ph) === 'delivered', `sent=${phSent.sent} phone=${status(ph)}`);

// the computer takes the delivery: it has its own unsent note on that same repair, so it asks instead of choosing
await computer();
const held = (await openConflicts(pc.adb)).find((c) => c.tbl === 'repairs' && c.localId === 1);
check('the computer asks instead of dropping either change', !!held, held ? `#${held.id} ${held.reason}` : `pc=${status(pc)}`);
if (held) await resolveConflict(pc.adb, held.id, 'remote');
check('his answer makes the computer show the delivery', status(pc) === 'delivered', `pc=${status(pc)}`);
check('with the money once and nothing left to pay', (pc.db.prepare('SELECT COUNT(*) AS n FROM repair_payments WHERE repair_id = 1 AND deleted_at IS NULL').get() as { n: number }).n === 1
  && (pc.db.prepare('SELECT remaining FROM v_repair_financials WHERE repair_id = 1').get() as { remaining: number }).remaining === 0);
check('and the answer costs the note the computer had typed on its own', (pc.db.prepare('SELECT notes FROM repairs WHERE id = 1').get() as { notes: string | null }).notes === null);

// the phone now reads the confirmation and, in the same run, the computer's older packet
const after = await phone();
check('THE DELIVERY SURVIVES the other device confirming it and its older packet coming back', status(ph) === 'delivered',
  `phone=${status(ph)} applied=${JSON.stringify(after.applied?.updated)} acked=${after.acknowledged}`);
check('and the delivered date is still set', deliveredAt(ph) !== null, String(deliveredAt(ph)));
check('the money he took is still recorded', (ph.db.prepare('SELECT COUNT(*) AS n FROM repair_payments WHERE repair_id = 1 AND deleted_at IS NULL').get() as { n: number }).n === 1);
check('and the repair is not back in the workshop list', (ph.db.prepare("SELECT COUNT(*) AS n FROM repairs WHERE id = 1 AND status = 'delivered'").get() as { n: number }).n === 1);

// nothing further moves it either
await computer(); await phone(); await computer();
check('further exchanges leave it delivered', status(pc) === 'delivered' && status(ph) === 'delivered', `pc=${status(pc)} phone=${status(ph)}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
