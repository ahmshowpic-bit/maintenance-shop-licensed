// Run: npx tsx tests/sync_held_payment_smoke.ts — money that arrives for a repair still waiting on his answer.
// His DV-0167: the computer delivered it and took the money; the phone kept it in الصيانة with no المتبقي line, because
// the repair row was held as a question while its payment landed on top. The money was never lost, but the card said
// «nothing left to pay» about a repair still in the workshop. Now the payment waits with the question and goes in when he
// answers — whichever way he answers, because the money really was taken.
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
const held = shape(ph.db, 1);
check('the repair is held as a question, as before', held.status === 'in_repair' && (first.applied?.conflicts.length ?? 0) === 1, `phone=${held.status}`);
check('and the payment waits with it instead of landing', held.pays === 0 && deferred(ph.db) === 1, `pays=${held.pays} waiting=${deferred(ph.db)}`);
check('so the card still shows the money owed, never «nothing left to pay»', held.remaining === 75000, String(held.remaining));

// the computer keeps the payment unsent, so the money is still on its way if anything happens to this database
const ackRaw = await store.get('sync/ack-pc.json');
const ack = JSON.parse(ackRaw ?? '{}') as { held?: Array<{ tbl: string; remoteId: number }> };
check('the computer is told to hold it rather than consider it delivered', !!ack.held?.some((h) => h.tbl === 'repair_payments'), JSON.stringify(ack.held ?? []));
await computer();
check('and the computer, which took the money, still has its own row for it', shape(pc.db, 1).pays === 1, `pc pays=${shape(pc.db, 1).pays}`);
const again = await phone();
check('a second copy does not pile up: still one waiting, still not applied', deferred(ph.db) === 1 && shape(ph.db, 1).pays === 0, `waiting=${deferred(ph.db)}`);

// he answers the question on the phone the way he was told tonight: take the computer's version
// (the other answer, «خد قيمة الفون», is refused by the database on the computer side: delivered_at cannot be cleared.
//  That is a separate gap, reported, and not part of this change.)
const q = (await openConflicts(ph.adb)).find((c) => c.tbl === 'repairs' && c.localId === 1);
check('the question is on the card, naming that repair', !!q, q ? `#${q.id} ${q.reason}` : 'none');
if (q) await resolveConflict(ph.adb, q.id, 'remote');
const answered = shape(ph.db, 1);
check('taking the computer\'s version shows it delivered on the phone', answered.status === 'delivered' && answered.deliveredAt !== null, JSON.stringify(answered));
check('and the money that was waiting goes in with the answer', answered.pays === 1 && answered.remaining === 50000, JSON.stringify(answered));
check('nothing is left waiting afterwards', deferred(ph.db) === 0, String(deferred(ph.db)));

// and it stays once: the money is not counted again on the following exchanges
await phone(); await computer(); await phone();
check('the money is counted once, not twice', shape(ph.db, 1).pays === 1 && shape(pc.db, 1).pays === 1, `phone=${shape(ph.db, 1).pays} pc=${shape(pc.db, 1).pays}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
