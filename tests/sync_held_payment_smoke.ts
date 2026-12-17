// Run: npx tsx tests/sync_held_payment_smoke.ts — money arriving for a repair the phone also edited.
// His DV-0167: the computer delivered it and took the money; the phone had its own note on the same repair.
// Protocol 2: different fields both apply and the payment lands immediately — there is no held-payment-on-a-
// question mechanism any more, and no question. The card shows delivered, the note, and the money once.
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'held-payment-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const open = (name: string) => { const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return { db: o.db, adb: new NodeADb(o.db) }; };

const ph = open('ph.db'); const pc = open('pc.db');
const store = memoryStore();
const phone = () => syncOnce(ph.adb, { device: 'android', peer: 'pc', store });
const computer = () => syncOnce(pc.adb, { device: 'pc', peer: 'android', store });
const shape = (db: typeof ph.db, id: number) => {
  const r = db.prepare('SELECT status, delivered_at, notes FROM repairs WHERE id = ?').get(id) as { status: string; delivered_at: string | null; notes: string | null };
  const f = db.prepare('SELECT remaining FROM v_repair_financials WHERE repair_id = ?').get(id) as { remaining: number } | undefined;
  const pays = (db.prepare('SELECT COUNT(*) AS n FROM repair_payments WHERE repair_id = ? AND deleted_at IS NULL').get(id) as { n: number }).n;
  return { status: r.status, deliveredAt: r.delivered_at, notes: r.notes, remaining: f ? f.remaining : null, pays };
};
const deferred = (db: typeof ph.db) => (db.prepare('SELECT COUNT(*) AS n FROM sync_deferred').get() as { n: number }).n;

// the repair is on both devices, nothing paid yet
ph.db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد مصطفى','01111245387')").run();
ph.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at) VALUES (167,'DV-0167',167,1,'X626B','بطارية',75000,75000,'in_repair','2026-12-14T09:00:00.000Z')").run();
await phone(); await computer();
check('both sides start in the workshop with the full amount owed', shape(ph.db, 1).remaining === 75000 && shape(pc.db, 1).remaining === 75000,
  `phone=${shape(ph.db, 1).remaining} pc=${shape(pc.db, 1).remaining}`);

// the phone has its own unsent note on that repair, and the computer delivers it and takes part of the money
ph.db.prepare("UPDATE repairs SET notes = 'اتصل قبل الظهر' WHERE id = 1").run();
pc.db.prepare("UPDATE repairs SET status = 'delivered' WHERE id = 1").run();
pc.db.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1, 25000, '2026-12-16T20:00:00.000Z')").run();
await computer();
const first = await phone();
const landed = shape(ph.db, 1);
check('the delivery applies despite the phone note (different fields)', landed.status === 'delivered' && landed.deliveredAt !== null, `phone=${landed.status}`);
check('and the payment lands immediately, not held', landed.pays === 1 && deferred(ph.db) === 0, `pays=${landed.pays} waiting=${deferred(ph.db)}`);
check('so the card shows the true remainder', landed.remaining === 50000, String(landed.remaining));
check('the phone note survives the delivery', landed.notes === 'اتصل قبل الظهر', String(landed.notes));
check('no question is raised', (first.applied?.conflicts.length ?? 0) === 0 && (await openConflicts(ph.adb)).length === 0);

// the ack does not tell the computer to hold anything back
const ackRaw = await store.get('sync/ack-pc.json');
const ack = JSON.parse(ackRaw ?? '{}') as { held?: Array<{ tbl: string; remoteId: number }> };
check('nothing is reported held to the computer', !(ack.held ?? []).some((h) => h.tbl === 'repair_payments'), JSON.stringify(ack.held ?? []));
await computer();
check('and the computer, which took the money, still has its own row for it', shape(pc.db, 1).pays === 1, `pc pays=${shape(pc.db, 1).pays}`);
await phone();
check('a second exchange does not pile up a copy', deferred(ph.db) === 0 && shape(ph.db, 1).pays === 1, `waiting=${deferred(ph.db)}`);

// and it stays once: the money is not counted again on the following exchanges, and the note reaches the computer
await phone(); await computer(); await phone();
check('the money is counted once, not twice', shape(ph.db, 1).pays === 1 && shape(pc.db, 1).pays === 1, `phone=${shape(ph.db, 1).pays} pc=${shape(pc.db, 1).pays}`);
check('the note reached the computer too', shape(pc.db, 1).notes === 'اتصل قبل الظهر', String(shape(pc.db, 1).notes));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
