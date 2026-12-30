// Run: npx tsx tests/sync_identity_smoke.ts
//
// «معرّف ما يتكررش لكل صف جديد، والمستقبِل يرفض أي معرّف شافه قبل كده».
//
// The accounting rows are the ones that must never be counted twice: a payment, a drawer movement, a stock movement. This
// proof checks the four things that make a repeat impossible rather than repairable:
//
//   1. a new accounting row is given its identity by the database itself, not by the code path that wrote it
//   2. two rows can never share one identity (the index refuses it)
//   3. an accounting row arriving with no identity is refused and filed, not invented on this device
//   4. an accounting row arriving under an identity this device already holds lands on that row — one payment, not two
//   5. the ledger's immutability still holds after the migration that fills the column
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { applyMergeBundle } from '../backend/src/core/sync/merge';
import type { Row } from '../backend/src/core/sync/canonical';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ident-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const opened = openDatabase({ path: path.join(tmp, 'shop.db'), key: crypto.randomBytes(32) });
migrate({ db: opened.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: caps });
const db = new NodeADb(opened.db);
const raw = opened.db;

const customerId = Number(raw.prepare("INSERT INTO customers (name, phone) VALUES ('عميل','')").run().lastInsertRowid);
const repairId = Number(raw.prepare(`INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model,
  problem, labor_cost, total, status, received_at) VALUES (7,'DV-0007',7,?,'x689','شاشة',50000,50000,'ready','2026-12-29T10:00:00.000Z')`).run(customerId).lastInsertRowid);
const paymentId = Number(raw.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (?, 20000, '2026-12-29T11:00:00.000Z')").run(repairId).lastInsertRowid);

// 1. the identity is written by the database, and it is the row's own uid
const got = raw.prepare("SELECT identity AS sync_identity FROM accounting_identity WHERE tbl = 'repair_payments' AND local_id = ?").get(paymentId) as { sync_identity: string | null };
const uid = (raw.prepare("SELECT uid FROM sync_uid WHERE tbl = 'repair_payments' AND local_id = ?").get(paymentId) as { uid: string }).uid;
check('a new payment is given an identity without the writer asking', !!got.sync_identity, String(got.sync_identity));
check('and it is the row’s own identity, not a second one', got.sync_identity === uid, `${got.sync_identity} vs ${uid}`);

// 2. two rows can never share one identity
let refused = false;
try {
  raw.prepare("INSERT INTO accounting_identity (tbl, local_id, identity) VALUES ('repair_payments', ?, ?)")
    .run(paymentId + 999, got.sync_identity);
} catch { refused = true; }
check('a second row cannot take an identity already used', refused, refused ? 'refused by the index' : 'ACCEPTED');

// 3. an accounting row that arrives with no identity is refused, not invented
// A drawer movement: money, no parent row to wait on, so the arrival reaches the identity check itself.
const noIdentity: Row = { id: 900, kind: 'deposit', amount: 5000, note: '',
  __author: 'android', __seq: 4, __acceptedAt: '2026-12-30T00:20:00.000Z', __changed: [], __changeId: 'chg-1' } as unknown as Row;
const before = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM capital_transactions'))!.n;
const rejected = await applyMergeBundle(db, { from: 'android', rows: { capital_transactions: [noIdentity] } });
const after = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM capital_transactions'))!.n;
check('a payment arriving with no identity is refused', (rejected.rejected ?? []).length === 1, JSON.stringify(rejected.rejected));
check('and it is not counted', after === before, `${before} → ${after}`);

// 4. the same movement arriving under the identity we already hold lands on that row — one payment, not two
raw.prepare("INSERT INTO capital_transactions (kind, amount, note) VALUES ('deposit', 5000, '')").run();
const capId = Number(raw.prepare("SELECT id FROM capital_transactions ORDER BY id DESC LIMIT 1").get()!.id);
const capUid = (raw.prepare("SELECT uid FROM sync_uid WHERE tbl = 'capital_transactions' AND local_id = ?").get(capId) as { uid: string }).uid;
const capCount = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM capital_transactions'))!.n;
const held = await applyMergeBundle(db, { from: 'android', rows: { capital_transactions: [{ ...noIdentity, __uid: capUid } as Row] } });
const still = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM capital_transactions'))!.n;
check('the same movement under its own identity does not become a second movement', still === capCount,
  `${capCount} → ${still} (deduped ${held.deduped.capital_transactions ?? 0}, unchanged ${held.unchanged})`);

// 5. the ledger is still immutable after the migration that filled the column
let immutable = false;
try { raw.prepare("UPDATE capital_transactions SET amount = amount + 1").run(); } catch (e) { immutable = String(e).includes('LEDGER_IMMUTABLE'); }
check('the ledger still refuses to be rewritten', immutable);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
