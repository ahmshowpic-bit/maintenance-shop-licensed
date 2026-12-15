// Run: npx tsx tests/delivery_travels_smoke.ts — does a delivery made on one device reach the other?
// He delivered DV-0167 on the computer (status delivered, 250 collected, date stamped). The computer is right; the phone
// still lists it under الصيانة with nothing left to pay. This is the happy path in both directions: deliver with a
// payment on one side, one exchange, and the other side must show the same repair out of the workshop, with the money
// once and the delivered date.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildContainer } from '../backend/src/container';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { syncOnce, memoryStore } from '../backend/src/core/sync/transport';
import { openConflicts, resolveConflict } from '../backend/src/core/sync/conflicts';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-travels-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const open = (name: string) => { const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return o; };

const phDb = open('ph.db'); const pcDb = open('pc.db');
const ph = new NodeADb(phDb.db); const pc = new NodeADb(pcDb.db);
const store = memoryStore();
const phone = () => syncOnce(ph, { device: 'android', peer: 'pc', store });
const computer = () => syncOnce(pc, { device: 'pc', peer: 'android', store });
const phDevices = buildContainer({ db: phDb.db, capabilities: phDb.capabilities }).services.devices;
const pcDevices = buildContainer({ db: pcDb.db, capabilities: pcDb.capabilities }).services.devices;

const shape = (db: { prepare: (s: string) => { get: (...a: unknown[]) => unknown } }, id: number) => {
  const r = db.prepare('SELECT status, delivered_at FROM repairs WHERE id = ?').get(id) as { status: string; delivered_at: string | null };
  const f = db.prepare('SELECT remaining FROM v_repair_financials WHERE repair_id = ?').get(id) as { remaining: number } | undefined;
  const pays = (db.prepare('SELECT COUNT(*) AS n FROM repair_payments WHERE repair_id = ? AND deleted_at IS NULL').get(id) as { n: number }).n;
  return { status: r.status, deliveredAt: r.delivered_at, remaining: f ? f.remaining : null, pays };
};

// ---- the phone creates the repair, the computer takes it
phDb.db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد مصطفى','01111245387')").run();
phDb.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at) VALUES (167,'DV-0167',167,1,'X626B','بطارية',25000,25000,'in_repair','2026-12-14T09:00:00.000Z')").run();
await phone(); await computer();
const pcId = (pcDb.db.prepare("SELECT id FROM repairs WHERE device_code = 'DV-0167'").get() as { id: number }).id;
check('both sides start in the workshop', shape(phDb.db, 1).status === 'in_repair' && shape(pcDb.db, pcId).status === 'in_repair', `${shape(phDb.db, 1).status}/${shape(pcDb.db, pcId).status}`);

// ---- he delivers it on the COMPUTER, with the money
pcDevices.addPayment(pcId, { amount: 25000, paidAt: '2026-12-16T19:00:00.000Z' });
pcDevices.changeStatus(pcId, 'delivered', null);
check('the computer shows it delivered with nothing left to pay', shape(pcDb.db, pcId).status === 'delivered' && shape(pcDb.db, pcId).remaining === 0, JSON.stringify(shape(pcDb.db, pcId)));
await computer();          // publishes the delivery
const took = await phone(); // the phone takes it
const onPhone = shape(phDb.db, 1);
check('the phone shows it delivered', onPhone.status === 'delivered', `phone=${onPhone.status} applied=${JSON.stringify(took.applied?.updated)} questions=${took.applied?.conflicts.length ?? 0}`);
check('the phone has the delivered date', onPhone.deliveredAt !== null, String(onPhone.deliveredAt));
check('the phone has the money once', onPhone.pays === 1, `${onPhone.pays} payments`);
check('and nothing is left to pay on the phone', onPhone.remaining === 0, String(onPhone.remaining));

// ---- and the other way round: the phone delivers the next one, the computer takes it
phDb.db.prepare("INSERT INTO customers (name, phone) VALUES ('عمرو عبد الرحيم','01142253934')").run();
phDb.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at) VALUES (165,'DV-0165',165,2,'A10S','شاشة وفريم',75000,75000,'in_repair','2026-12-14T09:00:00.000Z')").run();
await phone(); await computer();
const phId = (phDb.db.prepare("SELECT id FROM repairs WHERE device_code = 'DV-0165'").get() as { id: number }).id;
const pcId2 = (pcDb.db.prepare("SELECT id FROM repairs WHERE device_code = 'DV-0165'").get() as { id: number }).id;
phDevices.addPayment(phId, { amount: 75000, paidAt: '2026-12-16T19:30:00.000Z' });
phDevices.changeStatus(phId, 'delivered', null);
await phone();
const took2 = await computer();
const onPc = shape(pcDb.db, pcId2);
check('the computer takes a delivery made on the phone', onPc.status === 'delivered', `pc=${onPc.status} applied=${JSON.stringify(took2.applied?.updated)} questions=${took2.applied?.conflicts.length ?? 0}`);
check('with the money once and nothing left to pay', onPc.pays === 1 && onPc.remaining === 0, JSON.stringify(onPc));


// ---- the case he is actually in: the phone had its own unsent edit to that repair when the computer delivered it
phDb.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at) VALUES (168,'DV-0168',168,1,'X626B','شحن',25000,25000,'in_repair','2026-12-14T10:00:00.000Z')").run();
await phone(); await computer();
const phId3 = (phDb.db.prepare("SELECT id FROM repairs WHERE device_code = 'DV-0168'").get() as { id: number }).id;
const pcId3 = (pcDb.db.prepare("SELECT id FROM repairs WHERE device_code = 'DV-0168'").get() as { id: number }).id;
phDb.db.prepare("UPDATE repairs SET notes = 'اتصل قبل الظهر' WHERE id = ?").run(phId3);   // his own edit, not sent yet
pcDevices.addPayment(pcId3, { amount: 25000, paidAt: '2026-12-16T20:00:00.000Z' });
pcDevices.changeStatus(pcId3, 'delivered', null);
await computer();
const took3 = await phone();
const held = shape(phDb.db, phId3);
check('when the phone has its own edit, the delivery is held as a question instead of applied', held.status === 'in_repair' && (took3.applied?.conflicts.length ?? 0) === 1,
  `phone=${held.status} questions=${took3.applied?.conflicts.length ?? 0}`);
check('the money waits with the question instead of landing on a held repair', held.pays === 0 && held.remaining === 25000, JSON.stringify(held));
check('so the phone cannot say «nothing left to pay» about a repair still in الصيانة', (held.remaining ?? 0) > 0, String(held.remaining));
const q = (await openConflicts(ph)).find((x) => x.tbl === 'repairs' && x.localId === phId3);
check('the question is on the card, naming that repair', !!q, q ? `#${q.id} ${q.reason}` : 'none');
if (q) await resolveConflict(ph, q.id, 'remote');
const fixed = shape(phDb.db, phId3);
check('answering «خد قيمة الكومبيوتر» makes the phone show it delivered', fixed.status === 'delivered', `phone=${fixed.status}`);
check('and the money that was waiting goes in with the answer', fixed.pays === 1 && fixed.remaining === 0, JSON.stringify(fixed));
check('with the money still there once and nothing left to pay', fixed.pays === 1 && fixed.remaining === 0, JSON.stringify(fixed));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
