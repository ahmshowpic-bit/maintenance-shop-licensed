// Run: npx tsx tests/ledger_identity_replay_smoke.ts
//
// Regression case 3: the same ledger entry replayed across a restart and a restore is ONE posting, while a real second entry
// with the same amount and its own identity is TWO. A stable identity cannot tell two independently typed identical payments
// apart — that is a product rule question for the owner, not something this proof invents — so what is proven here is only
// what the code can honestly claim: a replay is not a new payment, and a genuinely new payment is never swallowed.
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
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

phDb.db.prepare("INSERT INTO customers (name, phone) VALUES ('عميل','')").run();
phDb.db.prepare(`INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total,
  status, received_at) VALUES (2,'DV-0002',2,1,'x689','شاشة',60000,60000,'ready','2026-12-28T10:00:00.000Z')`).run();
phDb.db.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1, 25000, '2026-12-28T11:00:00.000Z')").run();

const count = async (d: NodeADb) => (await d.get<{ n: number }>('SELECT COUNT(*) AS n FROM repair_payments'))!.n;
const total = async (d: NodeADb) => (await d.get<{ s: number }>('SELECT COALESCE(SUM(amount),0) AS s FROM repair_payments'))!.s;

await phone();
await computer();
check('the payment arrived once', (await count(pc)) === 1 && (await total(pc)) === 25000);

// A restart on the phone and a restore on the computer both replay the same journal: the same entry, the same identity.
for (const key of Object.keys(store.files)) if (/ack/i.test(key)) delete store.files[key];
await phone();
await computer();
check('a replay across the restart and the restore is still one posting', (await count(pc)) === 1, `${await count(pc)} posting(s)`);
check('and the money is not doubled', (await total(pc)) === 25000, String(await total(pc)));

// Now a REAL second payment of the same amount, typed separately: its own identity, and it must count.
phDb.db.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1, 25000, '2026-12-28T15:00:00.000Z')").run();
await phone();
await computer();
check('a genuinely new payment of the same amount is counted', (await count(pc)) === 2, `${await count(pc)} posting(s)`);
check('and the money reflects both', (await total(pc)) === 50000, String(await total(pc)));

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
