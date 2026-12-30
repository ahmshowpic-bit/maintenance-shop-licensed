// Run: npx tsx tests/offline_replay_smoke.ts
//
// Regression case 1: a phone works offline for days, the computer keeps working too, and on reconnect the connection is cut
// AFTER the apply but BEFORE the acknowledgement, so the same packet is replayed. Expected: nothing lost, nothing counted
// twice, and the second delivery recognised as the same work rather than a new payment.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { syncOnce, memoryStore } from '../backend/src/core/sync/transport';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'offline-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const open = (name: string) => {
  const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) });
  migrate({ db: o.db, dir, capabilities: caps });
  return o;
};
const phDb = open('ph.db');
const pcDb = open('pc.db');
const ph = new NodeADb(phDb.db);
const pc = new NodeADb(pcDb.db);
const store = memoryStore();
const phone = () => syncOnce(ph, { device: 'android', peer: 'pc', store });
const computer = () => syncOnce(pc, { device: 'pc', peer: 'android', store });

// Days of work on the phone, alone: a repair, its payment, and a drawer movement.
phDb.db.prepare("INSERT INTO customers (name, phone) VALUES ('عميل','')").run();
phDb.db.prepare(`INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total,
  status, received_at) VALUES (3,'DV-0003',3,1,'x689','شاشة',90000,90000,'ready','2026-12-27T10:00:00.000Z')`).run();
phDb.db.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1, 40000, '2026-12-27T11:00:00.000Z')").run();
phDb.db.prepare("INSERT INTO capital_transactions (kind, amount, note) VALUES ('deposit', 40000, 'دفعة')").run();
// ...and the computer kept working in the same period.
pcDb.db.prepare("INSERT INTO customers (name, phone) VALUES ('عميل تاني','')").run();

const paymentCount = async (d: NodeADb) => (await d.get<{ n: number }>('SELECT COUNT(*) AS n FROM repair_payments'))!.n;
const drawerTotal = async (d: NodeADb) => (await d.get<{ s: number }>('SELECT COALESCE(SUM(amount),0) AS s FROM capital_transactions'))!.s;

await phone();                       // the packet goes up
await computer();                    // the computer applies it
check('the computer received the phone’s work', (await paymentCount(pc)) === 1 && (await drawerTotal(pc)) === 40000);

// THE CUT: the acknowledgement never reaches the phone, so the phone still believes the packet is unacknowledged.
for (const key of Object.keys(store.files)) if (/ack/i.test(key)) delete store.files[key];
await phone();                       // the phone re-sends the same packet
await computer();                    // the computer sees it again
check('the replay did not create a second payment', (await paymentCount(pc)) === 1, `${await paymentCount(pc)} payment(s)`);
check('and did not count the money twice', (await drawerTotal(pc)) === 40000, String(await drawerTotal(pc)));
check('the computer’s own work is still there', (await pc.get<{ n: number }>('SELECT COUNT(*) AS n FROM customers'))!.n === 2);

// A third round, to prove the replay is stable rather than merely once-tolerated.
await phone();
await computer();
check('a second replay changes nothing either', (await paymentCount(pc)) === 1 && (await drawerTotal(pc)) === 40000,
  `${await paymentCount(pc)} payment(s), ${await drawerTotal(pc)} in the drawer`);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
