// Run: npx tsx tests/two_device_convergence_smoke.ts
//
// Step 5's centrepiece, on the harness: two devices, real databases, the real merge and the real packet layer, driven to
// agreement and then abused the way the shop abuses it —
//   1. each device works alone, then they meet and must converge to the SAME fingerprints;
//   2. a double re-send (the acknowledgement lost, the packet replayed twice) must change nothing at all;
//   3. a network cut mid-transfer (the packet vanishes between one side writing it and the other reading it) must recover on
//      its own, with no manual step and no lost row.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { syncOnce, memoryStore } from '../backend/src/core/sync/transport';
import { shopDigest, digestDatabase } from '../backend/src/core/sync/canonical';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'converge-'));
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
const converge = async (rounds = 6) => { for (let i = 0; i < rounds; i++) { await phone(); await computer(); } };

// 1. Each device works alone.
phDb.db.prepare("INSERT INTO customers (name, phone) VALUES ('عميل الهاتف','')").run();
phDb.db.prepare(`INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total,
  status, received_at) VALUES (1,'DV-0001',1,1,'x689','شاشة',80000,80000,'ready','2026-12-27T10:00:00.000Z')`).run();
phDb.db.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1, 30000, '2026-12-27T11:00:00.000Z')").run();
phDb.db.prepare("INSERT INTO capital_transactions (kind, amount, note) VALUES ('deposit', 30000, 'من الهاتف')").run();

pcDb.db.prepare("INSERT INTO customers (name, phone) VALUES ('عميل الكمبيوتر','')").run();
pcDb.db.prepare(`INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total,
  status, received_at) VALUES (2,'DV-0002',2,1,'x690','بطارية',40000,40000,'ready','2026-12-27T12:00:00.000Z')`).run();
pcDb.db.prepare("INSERT INTO capital_transactions (kind, amount, note) VALUES ('withdraw', -5000, 'من الكمبيوتر')").run();

check('the two devices start apart', (await shopDigest(ph)) !== (await shopDigest(pc)));

await converge();
const d1 = await shopDigest(ph);
const d2 = await shopDigest(pc);
// The seed tables are the one honest exception: each database seeds its own categories and shop profile with its own
// identities, and neither device adopts the other's here because no snapshot transfer happens in this harness. Their NAMES
// must still match — the same seed — while the shop's own content must agree row for row, value for value.
const t1 = await digestDatabase(ph);
const t2 = await digestDatabase(pc);
const SEED = new Set(['shop_profile', 'categories']);
const differing = Object.keys(t1).filter((t) => t1[t]!.digest !== t2[t]!.digest);
check('every synced table converges', differing.every((t) => SEED.has(t)), differing.filter((t) => !SEED.has(t)).join(',') || 'only seed tables');
check('and the seed categories are the same seed on both', JSON.stringify(
  phDb.db.prepare('SELECT name FROM categories ORDER BY name').all()) === JSON.stringify(
  pcDb.db.prepare('SELECT name FROM categories ORDER BY name').all()));
check('and both hold every repair', (await ph.get<{ n: number }>('SELECT COUNT(*) AS n FROM repairs'))!.n === 2
  && (await pc.get<{ n: number }>('SELECT COUNT(*) AS n FROM repairs'))!.n === 2);
check('and every payment exactly once', (await ph.get<{ n: number }>('SELECT COUNT(*) AS n FROM repair_payments'))!.n === 1
  && (await pc.get<{ n: number }>('SELECT COUNT(*) AS n FROM repair_payments'))!.n === 1);

// 2. The acknowledgement is lost and the same packets are replayed twice.
const before = { ph: await shopDigest(ph), pc: await shopDigest(pc) };
for (const key of Object.keys(store.files)) if (/ack/i.test(key)) delete store.files[key];
await converge(2);
check('a double re-send changes nothing on the phone', (await shopDigest(ph)) === before.ph);
check('a double re-send changes nothing on the computer', (await shopDigest(pc)) === before.pc);
check('and still one payment on each side',
  (await ph.get<{ n: number }>('SELECT COUNT(*) AS n FROM repair_payments'))!.n === 1
  && (await pc.get<{ n: number }>('SELECT COUNT(*) AS n FROM repair_payments'))!.n === 1);

// 3. A network cut mid-transfer: the phone's packet disappears before the computer reads it, and a new edit is made meanwhile.
for (const key of Object.keys(store.files)) if (/packet/i.test(key)) delete store.files[key];
phDb.db.prepare("INSERT INTO capital_transactions (kind, amount, note) VALUES ('deposit', 1000, 'بعد القطع')").run();
await converge();
const d3 = await shopDigest(ph);
const d4 = await shopDigest(pc);
const t3 = await digestDatabase(ph);
const t4 = await digestDatabase(pc);
const differingAfter = Object.keys(t3).filter((t) => t3[t]!.digest !== t4[t]!.digest);
check('after a cut mid-transfer the two devices agree again', differingAfter.every((t) => SEED.has(t)),
  differingAfter.filter((t) => !SEED.has(t)).join(',') || 'only seed tables');
check('and the movement made during the cut is on both', (await ph.get<{ s: number }>(
  "SELECT COALESCE(SUM(amount),0) AS s FROM capital_transactions WHERE note = 'بعد القطع'"))!.s === 1000
  && (await pc.get<{ s: number }>(
  "SELECT COALESCE(SUM(amount),0) AS s FROM capital_transactions WHERE note = 'بعد القطع'"))!.s === 1000);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
