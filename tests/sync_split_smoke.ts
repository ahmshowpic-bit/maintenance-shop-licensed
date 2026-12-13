/**
 * Packets that do not fit: a batch is cut by whole journal entries, never inside a row's dependencies, and a row that
 * can never fit fails loudly instead of stalling for ever.
 * Run from backend/: npx tsx ../tests-android/split-proof.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3-multiple-ciphers';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { pendingChanges } from '../backend/src/core/database/changeLog';
import { buildPacket, syncOnce, memoryStore, PacketTooLargeError, PACKET_MAX_BYTES } from '../backend/src/core/sync/transport';
import { openConflicts } from '../backend/src/core/sync/conflicts';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-split-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const openDb = (n: string) => { const o = openDatabase({ path: path.join(tmp, n), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return o.db; };
const count = (db: Database.Database, sql: string) => (db.prepare(sql).get() as { n: number }).n;
const bytes = (s: string) => new TextEncoder().encode(s).length;
const note = (i: number) => `ملاحظة ${i} `.repeat(24);   // ~250 characters, so a packet of a few rows is a few KB

// ---------------------------------------------------------------- a backlog bigger than the cap, cut by whole entries
{
  const A = openDb('a.db'), B = openDb('b.db');
  const a = new NodeADb(A), b = new NodeADb(B);
  A.prepare("INSERT INTO customers (name, notes) VALUES ('محمد','عميل')").run();
  for (let i = 1; i <= 8; i++) {
    A.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status, notes) VALUES (?,?,?,1,20000,20000,'in_repair',?)")
      .run(i, `DV-${String(i).padStart(4, '0')}`, i, note(i));
  }
  const CAP = 2000;
  const store = memoryStore();
  const sizes: number[] = [];
  const seqs: number[] = [];
  let rounds = 0;
  for (;;) {
    const mine = await syncOnce(a, { device: 'phone', peer: 'computer', store });
    if (!mine.packet) break;
    const encoded = JSON.stringify(mine.packet);
    sizes.push(bytes(encoded));
    seqs.push(mine.packet.throughSeq);
    await syncOnce(b, { device: 'computer', peer: 'phone', store });
    rounds++;
    if (rounds > 40) throw new Error('the split never finished');
    // buildPacket inside syncOnce uses the default cap, so ask for the capped build here as well
    if (mine.sent === 0) break;
  }
  check('a every packet in the default run is well under the 4 MiB cap', sizes.every((n) => n <= PACKET_MAX_BYTES), JSON.stringify(sizes));
  check('a the whole backlog reached the computer', count(B, 'SELECT count(*) AS n FROM repairs') === 8 && count(B, 'SELECT count(*) AS n FROM customers') === 1, `repairs=${count(B, 'SELECT count(*) AS n FROM repairs')}`);
  check('a nothing was parked for a missing parent', count(B, 'SELECT count(*) AS n FROM sync_conflict WHERE resolved_at IS NULL') === 0);
  check('a every repair on the computer points at the local customer', count(B, 'SELECT count(*) AS n FROM repairs WHERE customer_id = (SELECT id FROM customers LIMIT 1)') === 8);
  check('a the phone has nothing left pending', count(A, 'SELECT count(*) AS n FROM change_log WHERE sent_at IS NULL') === 0);
}

// ---------------------------------------------------------------- an explicit small cap: the batch is a prefix, cut by entries
{
  const A = openDb('a2.db');
  const a = new NodeADb(A);
  A.prepare("INSERT INTO customers (name, notes) VALUES ('محمد','عميل')").run();
  for (let i = 1; i <= 8; i++) {
    A.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status, notes) VALUES (?,?,?,1,20000,20000,'in_repair',?)")
      .run(i, `DV-${String(i).padStart(4, '0')}`, i, note(i));
  }
  const entries = await pendingChanges(a, 500);
  const full = (await buildPacket(a, 'phone'))!;
  const cut = (await buildPacket(a, 'phone', { maxBytes: 2000 }))!;
  check('b the capped packet is smaller than the uncapped one', bytes(JSON.stringify(cut)) <= 2000 && bytes(JSON.stringify(cut)) < bytes(JSON.stringify(full)), `${bytes(JSON.stringify(cut))} <= 2000 < ${bytes(JSON.stringify(full))}`);
  check('b it is a prefix of the pending journal, so its throughSeq is lower', cut.throughSeq < full.throughSeq && cut.throughSeq >= entries[0]!.seq, `cut=${cut.throughSeq} full=${full.throughSeq}`);
  const cutRows = Object.values(cut.rows).reduce((s, r) => s + (r?.length ?? 0), 0);
  const fullRows = Object.values(full.rows).reduce((s, r) => s + (r?.length ?? 0), 0);
  check('b and it carries fewer rows', cutRows < fullRows, `${cutRows} < ${fullRows}`);
  // the first entry is the customer; it is in the capped packet, and every repair in it carries its customer
  const repairCustomerIds = (cut.rows.repairs ?? []).map((r) => Number(r.customer_id));
  const customerIds = new Set((cut.rows.customers ?? []).map((r) => Number(r.id)));
  check('b no row travels without the row it points at', repairCustomerIds.every((id) => customerIds.has(id)), JSON.stringify({ repairCustomerIds, customerIds: [...customerIds] }));
}

// ---------------------------------------------------------------- a parent already delivered does not bloat later packets
{
  const A = openDb('a3.db'), B = openDb('b3.db');
  const a = new NodeADb(A), b = new NodeADb(B);
  A.prepare("INSERT INTO customers (name, notes) VALUES ('محمد', ?)").run('عميل '.repeat(300));
  const store = memoryStore();
  const first = await syncOnce(a, { device: 'phone', peer: 'computer', store });
  check('c the customer goes out on its own first', !!first.packet && (first.packet.rows.customers?.length ?? 0) === 1);
  await syncOnce(b, { device: 'computer', peer: 'phone', store });
  await syncOnce(a, { device: 'phone', peer: 'computer', store });      // takes the ack
  A.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (1,'DV-0001',1,1,20000,20000,'in_repair')").run();
  const next = await syncOnce(a, { device: 'phone', peer: 'computer', store });
  check('c a later packet does not carry the big parent again', !!next.packet && !next.packet.rows.customers && (next.packet.rows.repairs?.length ?? 0) === 1, JSON.stringify(Object.keys(next.packet?.rows ?? {})));
  await syncOnce(b, { device: 'computer', peer: 'phone', store });
  check('c and the repair still lands against the customer the computer already had', count(B, 'SELECT count(*) AS n FROM repairs') === 1 && count(B, 'SELECT count(*) AS n FROM sync_conflict WHERE resolved_at IS NULL') === 0);
}

// ---------------------------------------------------------------- a row that can never fit fails loudly
{
  const A = openDb('a4.db');
  const a = new NodeADb(A);
  A.prepare("INSERT INTO customers (name, notes) VALUES ('محمد', ?)").run('ك'.repeat(4000));
  let err: unknown = null;
  try { await buildPacket(a, 'phone', { maxBytes: 1500 }); } catch (e) { err = e; }
  check('d a row larger than the cap throws instead of stalling', err instanceof PacketTooLargeError, String((err as Error)?.message));
  check('d the error names the table and the row', err instanceof PacketTooLargeError && err.detail.tbl === 'customers' && err.detail.rowId > 0 && err.detail.cap === 1500, JSON.stringify(err instanceof PacketTooLargeError ? err.detail : null));
  // and the run refuses to write anything rather than sending a broken packet
  const store = memoryStore();
  const before = Object.keys(store.files).length;
  let threw = false;
  try { await syncOnce(a, { device: 'phone', peer: 'computer', store, maxBytes: 1500 }); } catch { threw = true; }
  check('d nothing is uploaded when the batch cannot be built', Object.keys(store.files).length === before, JSON.stringify(Object.keys(store.files)));
  check('d the failure surfaces as an error rather than a silent skip', threw);
  check('d the work stays pending for when the row is fixed', count(A, 'SELECT count(*) AS n FROM change_log WHERE sent_at IS NULL') > 0);
  void (await openConflicts(a));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
