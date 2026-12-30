// Run: npx tsx tests/stale_ack_smoke.ts
//
// Regression case 2: a restore rolls the journal back and an OLD acknowledgement is delivered afterwards. The stale ack must
// not acknowledge work it never saw, and resuming must not erase work done after the backup. (The fresh-reinstall case is a
// separate proof on purpose: it is a different failure, not the same one twice.)
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { syncOnce, memoryStore } from '../backend/src/core/sync/transport';
import { digestDatabase } from '../backend/src/core/sync/canonical';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'staleack-'));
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
  status, received_at) VALUES (4,'DV-0004',4,1,'x689','شاشة',30000,30000,'ready','2026-12-28T10:00:00.000Z')`).run();
phDb.db.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1, 10000, '2026-12-28T11:00:00.000Z')").run();
await phone();
await computer();

// The OLD acknowledgement, kept exactly as it was delivered the first time.
const ackKeys = Object.keys(store.files).filter((k) => /ack/i.test(k));
check('an acknowledgement exists to go stale', ackKeys.length > 0, ackKeys.join(','));
const oldAck = ackKeys.map((k) => [k, store.files[k]] as const);

// The restore: the computer comes back from an older backup — the payment it had received is gone and its cursor is back.
pcDb.db.prepare('DELETE FROM repair_payments').run();
pcDb.db.prepare("UPDATE sync_peer SET applied_through = 0 WHERE peer = 'android'").run();

// The phone does new work after the backup, then the stale ack arrives.
phDb.db.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1, 5000, '2026-12-28T16:00:00.000Z')").run();
const before = (await ph.get<{ n: number }>('SELECT COUNT(*) AS n FROM change_log WHERE acked_at IS NULL'))!.n;
for (const [k, v] of oldAck) store.files[k] = v;      // the stale ack is delivered again
await phone();                                        // the phone consumes it
const after = (await ph.get<{ n: number }>('SELECT COUNT(*) AS n FROM change_log WHERE acked_at IS NULL'))!.n;
check('the stale ack did not swallow the new work', after >= 1, `${before} → ${after} unacknowledged`);

// The new work lands on the restored computer.
await computer();
check('the work done after the backup is not erased by the restore',
  (await pc.get<{ n: number }>('SELECT COUNT(*) AS n FROM repair_payments'))!.n >= 1);

// And the loss the restore caused is DETECTABLE, which is the whole point of the fingerprints: the phone still believes its
// earlier payment was delivered, so nothing re-sends it by itself — the reconcile pass is what notices, and it can only
// notice if the two devices' fingerprints for that section differ. This proof stops at «detectable» and says so: the
// re-send itself is the reconcile pass's job, proven separately (tests/section_hash_smoke.ts and the two-device proof).
const phDigest = await digestDatabase(ph);
const pcDigest = await digestDatabase(pc);
check('the restore leaves a difference the reconcile pass can see',
  phDigest.repair_payments!.digest !== pcDigest.repair_payments!.digest,
  `${phDigest.repair_payments!.count} vs ${pcDigest.repair_payments!.count} rows`);
check('and the difference is in that section, not everywhere',
  phDigest.repairs!.digest === pcDigest.repairs!.digest, 'the repair itself still agrees');

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
