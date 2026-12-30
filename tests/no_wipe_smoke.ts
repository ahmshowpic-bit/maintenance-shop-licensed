// Run: npx tsx tests/no_wipe_smoke.ts
//
// «عمره ما يمسح». An adoption must never delete the shop it is adopting into: not on the first chunk, not on a restart, and
// not because a caller said the owner confirmed. This proof drives downloadBootstrap on a device that already holds its own
// repair, with replaceConfirmed: true — the flag that used to open the wipe — and asserts that it is refused, that the state
// says why, and that the row is still there afterwards.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { downloadBootstrap, isSeedOnly } from '../backend/src/core/sync/protocol';
import type { FirestoreClient } from '../backend/src/core/sync/firestoreClient';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nowipe-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const opened = openDatabase({ path: path.join(tmp, 'phone.db'), key: crypto.randomBytes(32) });
migrate({ db: opened.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: caps });
const db = new NodeADb(opened.db);
const raw = opened.db;

const customerId = Number(raw.prepare("INSERT INTO customers (name, phone) VALUES ('عميل بتاعه','')").run().lastInsertRowid);
raw.prepare(`INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total,
  status, received_at) VALUES (77,'DV-0077',77,?,'x689','شاشة',50000,50000,'ready','2026-12-29T10:00:00.000Z')`).run(customerId);
raw.prepare('UPDATE sync_bootstrap SET generation = 5 WHERE id = 1').run();
// Nothing of the phone's own is waiting to be sent: the queue guard is silent, so the only thing standing between this
// phone and the wipe branch is the rule this proof is about.
raw.prepare("UPDATE change_log SET acked_at = '2026-12-29T10:05:00.000Z' WHERE acked_at IS NULL").run();

check('the phone is not seed-only: it holds its own repair', !(await isSeedOnly(db)));

// A client that can hand over a manifest and a chunk, so the only thing standing between this phone and a wipe is the guard.
const manifest = {
  generation: 5, cutoffSeq: 10, pcInstance: 'pc-1', phoneInstance: 'ph-1', ready: true,
  createdAt: '2026-12-29T09:00:00.000Z',
  chunks: [{ id: 'c1', digest: 'x', encoding: 'identity', rows: 0 }],
  tables: {},
};
const client = {
  getDoc: async (p: string) => (p === 'bootstrap/5'
    ? { fields: { ready: true, cutoffSeq: 10, pcInstance: 'pc-1', phoneInstance: 'ph-1', createdAt: manifest.createdAt, chunks: JSON.stringify(manifest.chunks), tables: '{}' } }
    : null),
} as unknown as FirestoreClient;

const progress = await downloadBootstrap(db, client, 'phone-uid', { replaceConfirmed: true });
// Two guards stand in front of the wipe and either one answering is a refusal: the phone still has its own unsent work,
// or it holds data of its own. What matters is that neither of them wipes anything.
const refused = ['phone-has-data', 'waiting-phone-changes'].includes(String(progress.detail));
check('an adoption onto a phone with its own data is refused, even with replaceConfirmed', refused,
  `${progress.state}/${progress.detail}`);
const still = (await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM repairs WHERE device_code = 'DV-0077'"))!.n;
check('and the owner’s repair is still there', still === 1, `${still} row(s)`);
const chunks = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_bootstrap_chunk'))!.n;
check('and no chunk was applied over it', chunks === 0, `${chunks} chunk record(s)`);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
