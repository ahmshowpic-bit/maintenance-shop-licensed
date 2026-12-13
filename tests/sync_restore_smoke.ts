/**
 * What a restore or a reinstall does to the exchange: the journal id changes, acks for the old journal are refused, and
 * the translations learned for the old ids are dropped instead of pointing at the wrong rows.
 * Run from backend/: npx tsx ../tests-android/restore-proof.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3-multiple-ciphers';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { rotateInstance, ensureInstance } from '../backend/src/core/sync/instance';
import { syncOnce, memoryStore, notePeerInstance } from '../backend/src/core/sync/transport';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-restore-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const openDb = (n: string) => { const o = openDatabase({ path: path.join(tmp, n), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return o.db; };

const A = openDb('a.db'), B = openDb('b.db');
const a = new NodeADb(A), b = new NodeADb(B);
const store = memoryStore();

// a paired shop: one customer and one repair, exchanged and acked both ways
A.prepare("INSERT INTO customers (name) VALUES ('محمد')").run();
A.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (1,'DV-0001',1,1,20000,20000,'in_repair')").run();
await syncOnce(a, { device: 'phone', peer: 'computer', store });
await syncOnce(b, { device: 'computer', peer: 'phone', store });
await syncOnce(a, { device: 'phone', peer: 'computer', store });
check('the two sides start in step', (A.prepare('SELECT count(*) AS n FROM repairs').get() as { n: number }).n === 1 && (B.prepare('SELECT count(*) AS n FROM repairs').get() as { n: number }).n === 1);
const instanceA = await ensureInstance(a);
const instanceB = await ensureInstance(b);
check('each device has its own journal id', instanceA.length === 32 && instanceB.length === 32 && instanceA !== instanceB);
// the computer sends something of its own, so the phone learns which journal it is on
B.prepare("INSERT INTO customers (name) VALUES ('عميل الكومبيوتر')").run();
await syncOnce(b, { device: 'computer', peer: 'phone', store });
await syncOnce(a, { device: 'phone', peer: 'computer', store });
check('and each knows the other\'s', (A.prepare("SELECT instance FROM sync_peer WHERE peer = 'computer'").get() as { instance: string }).instance === instanceB);
check('the phone learned at least one id translation from it', (A.prepare('SELECT count(*) AS n FROM id_map').get() as { n: number }).n > 0);

// ---- the computer is reinstalled: new journal id, same shop
await rotateInstance(b);
const newB = await ensureInstance(b);
check('a restore gives the computer a new journal id', newB !== instanceB);
const learnedBefore = (A.prepare('SELECT count(*) AS n FROM id_map').get() as { n: number }).n;
const seen = await notePeerInstance(a, 'computer', newB);
check('the phone notices the computer is on a new journal', seen.reset && (A.prepare("SELECT instance FROM sync_peer WHERE peer = 'computer'").get() as { instance: string }).instance === newB);
// A restore or a reinstall comes back with the SAME rows, so the translations it learned are still the right ones and
// are kept: throwing them away made a child row arrive as "missing reference" and stopped the shop converging. If the
// other side ever comes back as a different shop, its row does not match the snapshot held here, and that is a question
// for him, never an overwrite.
const snapsBefore = (A.prepare('SELECT count(*) AS n FROM sync_row').get() as { n: number }).n;
check('and keeps the id translations, because the same rows come back', learnedBefore > 0 && (A.prepare('SELECT count(*) AS n FROM id_map').get() as { n: number }).n === learnedBefore, `before=${learnedBefore}`);
check('the snapshots that turn a foreign row into a question are still there', snapsBefore > 0 && (A.prepare('SELECT count(*) AS n FROM sync_row').get() as { n: number }).n === snapsBefore, `snaps=${snapsBefore}`);
B.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (2,'DV-0002',2,1,30000,30000,'in_repair')").run();
await syncOnce(b, { device: 'computer', peer: 'phone', store });
const applied = await syncOnce(a, { device: 'phone', peer: 'computer', store });
check('the new repair still lands, with its customer translated again', (A.prepare('SELECT count(*) AS n FROM repairs').get() as { n: number }).n === 2 && (A.prepare('SELECT count(*) AS n FROM sync_conflict WHERE resolved_at IS NULL').get() as { n: number }).n === 0, JSON.stringify(applied.applied?.conflicts));

// ---- an ack written for the old journal cannot mark new work as sent
const pendingBefore = (B.prepare('SELECT count(*) AS n FROM change_log WHERE sent_at IS NULL').get() as { n: number }).n;
await store.put('sync/ack-computer.json', JSON.stringify({ throughSeq: 999999, instance: instanceB }));
const afterStale = await syncOnce(b, { device: 'computer', peer: 'phone', store });
check('an ack naming the previous journal marks nothing as sent', afterStale.acknowledged === 0 && (B.prepare('SELECT count(*) AS n FROM change_log WHERE sent_at IS NULL').get() as { n: number }).n === pendingBefore, `pending=${pendingBefore}`);

// ---- the phone restores a backup: same treatment on its side
await rotateInstance(a);
const staleA = instanceA;
await store.put('sync/ack-phone.json', JSON.stringify({ throughSeq: 999999, instance: staleA }));
A.prepare("INSERT INTO customers (name) VALUES ('سيد')").run();
const staleAck = await syncOnce(a, { device: 'phone', peer: 'computer', store });
check('the phone refuses an ack from before its own restore', staleAck.acknowledged === 0);
check('its new work stays pending, so it will be sent', (A.prepare('SELECT count(*) AS n FROM change_log WHERE sent_at IS NULL').get() as { n: number }).n > 0);
await syncOnce(b, { device: 'computer', peer: 'phone', store });
await store.put('sync/ack-phone.json', JSON.stringify({ throughSeq: staleAck.packet?.throughSeq ?? 0, instance: await ensureInstance(a) }));
const good = await syncOnce(a, { device: 'phone', peer: 'computer', store });
check('and an ack for the new journal is honoured', good.acknowledged > 0, String(good.acknowledged));

// ---- housekeeping: delivered entries are dropped after the retention, undelivered ones never
{
  const P = openDb('p.db');
  const p = new NodeADb(P);
  const store2 = memoryStore();
  P.prepare("INSERT INTO customers (name) VALUES ('محمد')").run();
  const first = await syncOnce(p, { device: 'phone', peer: 'computer', store: store2 });
  await store2.put('sync/ack-phone.json', JSON.stringify({ throughSeq: first.packet!.throughSeq, instance: first.packet!.instance }));
  await syncOnce(p, { device: 'phone', peer: 'computer', store: store2 });      // takes the ack: everything is delivered
  check('housekeeping: nothing is pruned while it is fresh', (P.prepare('SELECT count(*) AS n FROM change_log').get() as { n: number }).n > 0);
  // age the delivered entries past the retention, and add one undelivered entry
  P.prepare("UPDATE change_log SET at = '2026-01-01T00:00:00.000Z'").run();
  P.prepare("INSERT INTO customers (name) VALUES ('سيد')").run();
  const pruned = await syncOnce(p, { device: 'phone', peer: 'computer', store: store2 });
  check('housekeeping: delivered entries past the retention are dropped', pruned.pruned > 0 && (P.prepare('SELECT count(*) AS n FROM change_log WHERE sent_at IS NOT NULL').get() as { n: number }).n === 0, `pruned=${pruned.pruned}`);
  check('housekeeping: the undelivered entry is kept', (P.prepare('SELECT count(*) AS n FROM change_log WHERE sent_at IS NULL').get() as { n: number }).n === 1);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
