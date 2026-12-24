// Run: npx tsx tests/duplicate_lookalike_smoke.ts (from backend/)
//
// His case, from the screenshots (24/12/2026): the sync screen offered «توجد عمليتان متشابهتان — MB-0193 و DV-0078 —
// عميل طياري» with «دمج العمليتين». They were two different jobs, a month and a half apart, that happen to share the
// walk-in customer's name, the model, the fault and the fixed price. «دمج العمليتين» removes one of them and reverses
// its money.
//
// The rule this proof pins: two operations are the same operation only when they carry the same identity from the
// change log. Fields are never evidence. A pair that merely looks alike is not shown and no merge is offered; a record
// that really is present twice is still found, and a record delivered twice by sync is still stored once.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { detectDuplicates, openDuplicates, planDuplicate } from '../backend/src/core/sync/duplicates';
import { makeWorld, claim, pairAndBootstrap, count, checker, type Device } from './protocol_harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';

const { check, done } = checker();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dup-lookalike-'));
const dir = path.join(path.dirname(new URL(import.meta.url).pathname), '../backend/src/migrations');
const opened = openDatabase({ path: path.join(tmp, 'ph.db'), key: crypto.randomBytes(32) });
migrate({ db: opened.db, dir, capabilities: { sqliteVersion: '3.50', fts5: true, fts5Trigram: true } });
const db = opened.db;
const adb = new NodeADb(db);
const n = (sql: string, ...args: unknown[]): number => (db.prepare(sql).get(...(args as never[])) as { n: number }).n;

// ---- his two operations, exactly as the two cards read: same name, same device, same fault, same 600, both delivered
db.prepare("INSERT INTO customers (name, phone) VALUES ('عميل طياري','')").run();
const job = (number: number, prefix: string, received: string, delivered: string): number =>
  Number(db.prepare(`INSERT INTO repairs (repair_number, device_code, code_prefix, code_number, customer_id, device_model, problem,
      labor_cost, total, status, received_at, delivered_at)
    VALUES (?,?,?,?,1,'SAMSUNG A12','شاشة',60000,60000,'delivered',?,?)`)
    .run(number, `DV-${String(number).padStart(4, '0')}`, prefix, number, received, delivered).lastInsertRowid);
const a = job(193, 'MB', '2026-12-24T16:36:00.000Z', '2026-12-24T16:36:00.000Z');
const b = job(78, 'PC', '2026-11-05T15:53:00.000Z', '2026-11-05T15:53:00.000Z');
for (const id of [a, b]) {
  db.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (?, 60000, '2026-12-24T16:36:00.000Z')").run(id);
}

const found = await detectDuplicates(adb);
check('two different jobs that look alike raise no duplicate at all',
  found === 0 && (await openDuplicates(adb)).length === 0, `${found} open`);
check('nothing was recorded as a pair either, so no merge can be offered',
  n('SELECT COUNT(*) AS n FROM sync_duplicate') === 0, `${n('SELECT COUNT(*) AS n FROM sync_duplicate')} rows`);
let refused = '';
try { await planDuplicate(adb, 1); } catch (e) { refused = (e as Error).message; }
check('and asking for a merge plan for them is refused', refused === 'DUPLICATE_NOT_FOUND', refused);

// a pair the older rule had already recorded is closed, not shown: his banner disappears on the next exchange
db.prepare("INSERT INTO sync_duplicate (tbl, a_id, b_id, score) VALUES ('repairs', ?, ?, 'close')").run(Math.min(a, b), Math.max(a, b));
check('the stale pair from the old rule is still on file', n('SELECT COUNT(*) AS n FROM sync_duplicate WHERE decided_at IS NULL') === 1);
await detectDuplicates(adb);
check('one scan removes it and he is asked nothing',
  (await openDuplicates(adb)).length === 0 && n('SELECT COUNT(*) AS n FROM sync_duplicate') === 0,
  `${n('SELECT COUNT(*) AS n FROM sync_duplicate')} rows left`);

// ---- the same record genuinely present twice: one identity, two rows
const uid = (db.prepare("SELECT uid FROM sync_uid WHERE tbl = 'repairs' AND local_id = ?").get(a) as { uid: string }).uid;
db.prepare("INSERT INTO sync_uid_peer (tbl, uid, local_id) VALUES ('repairs', ?, ?)").run(uid, b);
const again = await detectDuplicates(adb);
const pairs = await openDuplicates(adb);
check('a row that carries the same identity as another is found', again === 1 && pairs.length === 1, `${again} open`);
check('and it names both codes as he reads them',
  [pairs[0]?.aLabel, pairs[0]?.bLabel].sort().join('/') === 'MB-0193/PC-0078', `${pairs[0]?.aLabel}/${pairs[0]?.bLabel}`);
const plan = await planDuplicate(adb, pairs[0]!.id);
check('the merge plan is available for a real duplicate', !!plan.survivor.label && !!plan.other.label,
  `${plan.survivor.label} keeps, ${plan.other.label} goes`);

// ---- and a record delivered twice by the other device is still stored once
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name) VALUES ('عميل طياري')");
await pc.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status) VALUES (7,'DV-0007',7,1,'SAMSUNG A12','شاشة',60000,60000,'in_repair')");
await pairAndBootstrap(pc, phone);
const tick = async (d: Device) => firestoreExchange(d.db, d.ctx);
await tick(phone); await tick(pc); await tick(phone);
await tick(phone); await tick(pc); await tick(phone);   // the same record delivered again and again
check('the same record delivered twice by sync is one row, not a duplicate',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM repairs WHERE device_code = 'DV-0007'")) === 1,
  `${await count(phone.db, "SELECT COUNT(*) AS n FROM repairs WHERE device_code = 'DV-0007'")} rows`);
check('and no duplicate is raised for it',
  (await detectDuplicates(phone.db)) === 0 && (await openDuplicates(phone.db)).length === 0);
await fake.close();

console.log('');
done();
