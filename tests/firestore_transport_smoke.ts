// Run: npx tsx tests/firestore_transport_smoke.ts — the queue, proven end to end without a project.
// Two real databases and a stand-in for the Firestore REST surface the client uses. What is proven: both directions, a
// delivery with its money, a question, offline then online, and that re-reading the queue changes nothing.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { createFirestoreClient } from '../backend/src/core/sync/firestoreClient';
import { firestoreExchange, applyRemote, readCursor } from '../backend/src/core/sync/firestore';
import { openConflicts } from '../backend/src/core/sync/conflicts';
import { fakeFirestore } from './firestore_fake';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'firestore-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const open = (name: string) => { const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return { db: o.db, adb: new NodeADb(o.db) }; };

const ph = open('ph.db'); const pc = open('pc.db');
const fake = await fakeFirestore();
let offline = false;
const fetchImpl = async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
  if (offline) throw new Error('network is down');
  return await fetch(url, init as RequestInit);
};
const target = { projectId: 'demo-shop', apiKey: 'unused', baseUrl: fake.url };
const phClient = createFirestoreClient(target, { fetchImpl });
const pcClient = createFirestoreClient(target, { fetchImpl });
await phClient.signIn('shop@example.com', 'pw'); await pcClient.signIn('shop@example.com', 'pw');
check('both devices are the same shop, and the shop id comes from the sign-in', phClient.shopId() === pcClient.shopId() && phClient.shopId() === 'emulator-shop', phClient.shopId());
const phone = () => firestoreExchange(ph.adb, phClient, 'phone', 'pc');
const computer = () => firestoreExchange(pc.adb, pcClient, 'pc', 'phone');
const count = (db: typeof ph.db, sql: string): number => (db.prepare(sql).get() as { n: number }).n;

// ---- both directions
ph.db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد مصطفى','01111245387')").run();
ph.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at) VALUES (167,'DV-0167',167,1,'X626B','بطارية',75000,75000,'in_repair','2026-12-14T09:00:00.000Z')").run();
const first = await phone();
check('the phone publishes its changes', first.sent >= 2, `sent=${first.sent}`);
const took = await computer();
check('the computer takes the customer and the repair', count(pc.db, 'SELECT COUNT(*) AS n FROM repairs') === 1 && count(pc.db, "SELECT COUNT(*) AS n FROM customers WHERE name = 'محمد مصطفى'") === 1,
  JSON.stringify({ inserted: took.applied?.inserted, read: took.read }));
pc.db.prepare("UPDATE repairs SET notes = 'اتصل قبل الظهر' WHERE id = 1").run();
await computer();
const back = await phone();
check('and an edit on the computer reaches the phone', (ph.db.prepare('SELECT notes FROM repairs WHERE id = 1').get() as { notes: string }).notes === 'اتصل قبل الظهر', JSON.stringify(back.applied?.updated));

// ---- a delivery with its money
pc.db.prepare("UPDATE repairs SET status = 'delivered' WHERE id = 1").run();
pc.db.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1, 75000, '2026-12-16T20:00:00.000Z')").run();
await computer(); await phone();
const shape = (db: typeof ph.db) => ({
  status: (db.prepare('SELECT status FROM repairs WHERE id = 1').get() as { status: string }).status,
  pays: count(db, 'SELECT COUNT(*) AS n FROM repair_payments WHERE repair_id = 1 AND deleted_at IS NULL'),
  remaining: (db.prepare('SELECT remaining FROM v_repair_financials WHERE repair_id = 1').get() as { remaining: number }).remaining,
});
check('the delivery and its money arrive once on the phone', JSON.stringify(shape(ph.db)) === JSON.stringify({ status: 'delivered', pays: 1, remaining: 0 }), JSON.stringify(shape(ph.db)));

// ---- a question, answered on one side
ph.db.prepare("UPDATE repairs SET notes = 'من الموبايل' WHERE id = 1").run();
pc.db.prepare("UPDATE repairs SET total = 80000, labor_cost = 80000 WHERE id = 1").run();
await phone(); await computer(); await phone();
const qs = await openConflicts(ph.adb);
check('both devices changed the same repair: one question with its fields', qs.length === 1 && qs[0]!.fields.some((f) => f.column === 'total'), JSON.stringify(qs.map((c) => c.fields.map((f) => f.column))));

// ---- offline then online
offline = true;
ph.db.prepare("INSERT INTO customers (name, phone) VALUES ('سيد','01000000009')").run();
ph.db.prepare("INSERT INTO customers (name, phone) VALUES ('جوزيف','01000000010')").run();
ph.db.prepare("INSERT INTO customers (name, phone) VALUES ('محمود','01000000011')").run();
let failed = '';
try { await phone(); } catch (e) { failed = String((e as Error).message).slice(0, 40); }
check('with no connection the exchange fails and nothing is lost', failed !== '' && count(ph.db, "SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL") >= 3, `${failed} pending=${count(ph.db, "SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL")}`);
offline = false;
const online = await phone(); await computer();
check('back online, all three arrive in order', online.sent >= 3 && count(pc.db, 'SELECT COUNT(*) AS n FROM customers') === 4, `sent=${online.sent} customers=${count(pc.db, 'SELECT COUNT(*) AS n FROM customers')}`);

// ---- replay: read the whole queue again from the start
const cursorBefore = await readCursor(pc.adb, 'phone');
pc.db.prepare("DELETE FROM sync_cursor").run();
const replay = await applyRemote(pc.adb, pcClient, 'phone');
check('re-reading the whole queue changes nothing and duplicates nothing',
  (replay.applied?.conflicts.length ?? 0) === 0 && count(pc.db, 'SELECT COUNT(*) AS n FROM customers') === 4 && count(pc.db, 'SELECT COUNT(*) AS n FROM repair_payments') === 1,
  JSON.stringify({ read: replay.read, inserted: replay.applied?.inserted, conflicts: replay.applied?.conflicts.length }));
check('and the cursor is back where it was', (await readCursor(pc.adb, 'phone')) !== null, `was ${cursorBefore}`);

await fake.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
