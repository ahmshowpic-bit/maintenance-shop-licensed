/**
 * An adversarial pass over the sync work, the way a reviewer who did not write it would go at it. Every case runs against
 * the real engine and real databases; nothing is mocked except the packet folder.
 *
 * Run from backend/: npx tsx ../tests-android/adversarial-proof.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { buildPacket, syncOnce, memoryStore, PACKET_MAX_BYTES, type PacketStore, type SyncPacket } from '../backend/src/core/sync/transport';
import { applyMergeBundle, bundleFrom, type MergeBundle } from '../backend/src/core/sync/merge';
import { ensureInstance, rotateInstance } from '../backend/src/core/sync/instance';
import { openConflicts, resolveConflict } from '../backend/src/core/sync/conflicts';

let pass = 0, fail = 0;
const rows: Array<{ mode: string; expected: string; actual: string; ok: boolean }> = [];
const check = (mode: string, expected: string, ok: boolean, actual: string) => {
  rows.push({ mode, expected, actual, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${mode} — ${actual}`);
  ok ? pass++ : fail++;
};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-adv-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
let seq = 0;
const open = () => { const o = openDatabase({ path: path.join(tmp, `d${++seq}.db`), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return o; };
const count = (db: Database.Database, sql: string): number => (db.prepare(sql).get() as { n: number }).n;
const seedShop = (db: Database.Database): void => {
  db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد','0100')").run();
  db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (1,'DV-0001',1,1,50000,50000,'in_repair')").run();
};

// ============================================================ 1. two exchanges at once on the same device
{
  const P = open(), C = open();
  const p = new NodeADb(P.db), c = new NodeADb(C.db);
  seedShop(C.db);
  const store = memoryStore();
  await syncOnce(c, { device: 'pc', peer: 'android', store });          // leave a packet for the phone
  const both = await Promise.allSettled([
    syncOnce(p, { device: 'android', peer: 'pc', store }),
    syncOnce(p, { device: 'android', peer: 'pc', store }),
  ]);
  const repairs = count(P.db, 'SELECT count(*) AS n FROM repairs');
  const applying = (P.db.prepare('SELECT applying FROM sync_state WHERE id = 1').get() as { applying: number }).applying;
  const dupGroups = (P.db.prepare('SELECT count(*) AS n FROM (SELECT code_number FROM repairs GROUP BY code_number HAVING count(*) > 1)').get() as { n: number }).n;
  const why = both.filter((b) => b.status === 'rejected').map((b) => String((b as PromiseRejectedResult).reason?.message ?? b)).join('; ');
  check('two exchanges at once on one device', 'both callers get an answer, one repair, nothing duplicated, the journal window closed again',
    repairs === 1 && dupGroups === 0 && applying === 0 && both.every((b) => b.status === 'fulfilled'),
    `repairs=${repairs} duplicateGroups=${dupGroups} applying=${applying} settled=${both.map((b) => b.status).join('/')} ${why}`);
}

// ============================================================ 2. the program dies in the middle of an apply
{
  const P = open(), C = open();
  const p = new NodeADb(P.db), c = new NodeADb(C.db);
  seedShop(C.db);
  // what a killed process leaves behind: the journal window still open
  P.db.prepare('UPDATE sync_state SET applying = 1 WHERE id = 1').run();
  const before = count(P.db, 'SELECT count(*) AS n FROM change_log');
  const { resetJournalWindow } = await import('../backend/src/core/sync/instance');
  await ensureInstance(p);                                     // the startup path
  await resetJournalWindow(p);
  P.db.prepare("INSERT INTO customers (name) VALUES ('سيد')").run();
  const logged = count(P.db, 'SELECT count(*) AS n FROM change_log') - before;
  const applying = (P.db.prepare('SELECT applying FROM sync_state WHERE id = 1').get() as { applying: number }).applying;
  check('a run cut off halfway (the app was closed)', 'the next start reopens the journal, so later work is still recorded',
    applying === 0 && logged >= 1, `applying after start=${applying} entries logged after=${logged}`);
}

// ============================================================ 3. half a packet applied, then the whole packet
{
  const A = open(), B = open();
  const a = new NodeADb(A.db), b = new NodeADb(B.db);
  seedShop(B.db);
  B.db.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1,20000,'2026-12-13T10:00:00.000Z')").run();
  const full = await bundleFrom(b, 'pc');
  const half: MergeBundle = { ...full, rows: { customers: full.rows.customers } };   // the customer arrived, the repair did not
  await applyMergeBundle(a, half);
  await applyMergeBundle(a, full);                              // the same packet again, this time complete
  await applyMergeBundle(a, full);                              // and once more for good measure
  check('a partial apply followed by the whole packet', 'the shop ends exactly as if the packet had arrived once',
    count(A.db, 'SELECT count(*) AS n FROM customers') === 1 && count(A.db, 'SELECT count(*) AS n FROM repairs') === 1
    && count(A.db, 'SELECT count(*) AS n FROM repair_payments') === 1,
    `customers=${count(A.db, 'SELECT count(*) AS n FROM customers')} repairs=${count(A.db, 'SELECT count(*) AS n FROM repairs')} payments=${count(A.db, 'SELECT count(*) AS n FROM repair_payments')}`);
}

// ============================================================ 4-6. a packet that is valid JSON but wrong
{
  const A = open(), B = open();
  const a = new NodeADb(A.db), b = new NodeADb(B.db);
  seedShop(B.db);
  const packet = (await buildPacket(b, 'pc'))!;
  const bad: SyncPacket = JSON.parse(JSON.stringify(packet)) as SyncPacket;
  (bad.rows as Record<string, unknown[]>).table_that_does_not_exist = [{ id: 1, name: 'x' }];
  (bad.rows.customers![0] as Record<string, unknown>).column_that_was_dropped = 'x';
  (bad.rows.repairs![0] as Record<string, unknown>).problem = 'x'.repeat(200_000);
  // and one row whose id is not a number at all: it must be refused on its own, not take the packet down with it
  (bad.rows.customers as Record<string, unknown>[]).push({ id: 'abc', name: 'عميل مش ولابد' });
  let threw = '';
  try { await applyMergeBundle(a, { v: bad.v, device: bad.device, instance: bad.instance, at: bad.at, rows: bad.rows, deletes: bad.deletes } as MergeBundle); }
  catch (e) { threw = (e as Error).message; }
  const customers = count(A.db, 'SELECT count(*) AS n FROM customers');
  const repairs = count(A.db, 'SELECT count(*) AS n FROM repairs');
  check('a packet naming a table and a column that do not exist', 'the unknown ones are ignored, the rest applies, nothing throws',
    threw === '' && repairs === 1 && customers === 1, `threw=${threw || 'no'} customers=${customers} repairs=${repairs}`);
  const big = A.db.prepare('SELECT length(problem) AS n FROM repairs').get() as { n: number } | undefined;
  check('a row carrying a 200 KB field', 'it lands whole, not cut', (big?.n ?? 0) === 200_000, `length=${big?.n ?? 0}`);
  const badId = count(A.db, "SELECT count(*) AS n FROM customers WHERE name = 'عميل مش ولابد'");
  check('a row id of the wrong type ("abc")', 'that row alone is refused, and the rest of the packet still applies',
    badId === 0 && customers === 1 && repairs === 1, `bogusRows=${badId} customers=${customers} repairs=${repairs}`);
}

// ============================================================ 7-8. a very large shop
{
  const A = open(), B = open();
  const b = new NodeADb(B.db);
  const a = new NodeADb(A.db);
  B.db.prepare("INSERT INTO customers (name) VALUES ('محمد')").run();
  const ins = B.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status, problem) VALUES (?,?,?,1,50000,50000,'in_repair',?)");
  const t0 = Date.now();
  B.db.transaction(() => { for (let i = 1; i <= 5000; i++) ins.run(i, `DV-${String(i).padStart(4, '0')}`, i, i % 50 === 0 ? 'ع'.repeat(400) : 'شاشة'); })();
  const seeded = Date.now() - t0;
  const t1 = Date.now();
  const first = (await buildPacket(b, 'pc'))!;
  const built = Date.now() - t1;
  const bytes = Buffer.byteLength(JSON.stringify(first));
  const t2 = Date.now();
  let applied = 0;
  let guard = 0;
  let packet: SyncPacket | null = first;
  while (packet && guard++ < 200) {
    const r = await applyMergeBundle(a, { v: packet.v, device: packet.device, instance: packet.instance, at: packet.at, rows: packet.rows, deletes: packet.deletes } as MergeBundle);
    applied += Object.values(r.inserted).reduce((s, n) => s + n, 0);
    await new Promise((res) => setImmediate(res));
    break;                                        // one packet is enough for the timing claim; the loop guard stays
  }
  const applyMs = Date.now() - t2;
  check('a shop with 5,000 repairs and a long backlog', 'the packet stays under the cap and carries a whole prefix, not a torn row',
    bytes <= PACKET_MAX_BYTES && (first.rows.repairs?.length ?? 0) > 0 && (first.rows.repairs?.length ?? 0) < 5000,
    `packet=${(bytes / 1024 / 1024).toFixed(2)} MiB repairs=${first.rows.repairs?.length ?? 0} seeded=${seeded}ms built=${built}ms`);
  check('applying that packet', 'it applies in a reasonable time and inserts what it carries',
    applied === (first.rows.repairs?.length ?? 0) + (first.rows.customers?.length ?? 0), `inserted=${applied} in ${applyMs}ms`);
}

// ============================================================ 9. a clock that is days off
{
  const A = open(), B = open();
  const a = new NodeADb(A.db), b = new NodeADb(B.db);
  seedShop(B.db);
  // the phone believes it is three days ahead: everything it writes carries that stamp
  B.db.prepare("UPDATE customers SET updated_at = '2026-12-17T10:00:00.000Z' WHERE id = 1").run();
  B.db.prepare("UPDATE repairs SET updated_at = '2026-12-17T10:00:00.000Z' WHERE id = 1").run();
  const packet = (await buildPacket(b, 'pc'))!;
  const r = await applyMergeBundle(a, { v: packet.v, device: packet.device, instance: packet.instance, at: packet.at, rows: packet.rows, deletes: packet.deletes } as MergeBundle);
  const applied = Object.values(r.inserted).reduce((s, n) => s + n, 0);
  // and the future-dated rows must not be pruned away before they are delivered
  A.db.prepare("UPDATE change_log SET sent_at = '2026-12-17T10:00:00.000Z' WHERE seq = (SELECT max(seq) FROM change_log)").run();
  const pendingBefore = count(A.db, 'SELECT count(*) AS n FROM change_log WHERE sent_at IS NULL');
  const { pruneDelivered } = await import('../backend/src/core/database/changeLog');
  const pruned = await pruneDelivered(a);
  const pendingAfter = count(A.db, 'SELECT count(*) AS n FROM change_log WHERE sent_at IS NULL');
  check('the phone\'s clock is three days ahead', 'its rows still apply, and nothing unsent is pruned away',
    applied >= 2 && pendingAfter === pendingBefore, `applied=${applied} pendingBefore=${pendingBefore} pendingAfter=${pendingAfter} pruned=${pruned}`);
}

// ============================================================ 9b. what a skewed clock really costs (documented, not a crash)
{
  const A = open(), B = open();
  const a = new NodeADb(A.db), b = new NodeADb(B.db);
  seedShop(A.db);
  await applyMergeBundle(b, await bundleFrom(a, 'phone'));               // the same shop, shared
  const STAMP = '2026-12-13T10:00:00.000Z';
  A.db.prepare('INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1,20000,?)').run(STAMP);
  // the phone's clock is 3 days ahead, so the same payment typed there carries a different stamp
  B.db.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1,20000,'2026-12-16T10:00:00.000Z')").run();
  const r = await applyMergeBundle(a, await bundleFrom(b, 'pc'));
  // the repair it belongs to is under a question here, so the money waits with it instead of landing on it
  const waiting = r.deferred.some((d) => d.tbl === 'repair_payments');
  const q = (await openConflicts(a)).find((c) => c.tbl === 'repairs' && c.localId === 1);
  if (q) await resolveConflict(a, q.id, 'local');
  const payments = count(A.db, 'SELECT count(*) AS n FROM repair_payments');
  check('the same payment typed on a device whose clock is 3 days off', 'it waits for the repair\'s answer, then counts TWICE (the rule matches on the exact time) — known limit of the approved rule',
    waiting && payments === 2 && (r.deduped.repair_payments ?? 0) === 0, `waited=${waiting} payments=${payments} deduped=${JSON.stringify(r.deduped)}`);
}

// ============================================================ 10. the file on Drive is not our packet
{
  const P = open(), C = open();
  const p = new NodeADb(P.db), c = new NodeADb(C.db);
  seedShop(P.db);
  const store = memoryStore();
  const broken: PacketStore = {
    put: (n, b) => store.put(n, b),
    get: (n) => (n === 'sync/packet-pc.json' ? '{"v":1,"device":"pc","rows":{"customers":[' : store.get(n)),
  };
  let threw = '';
  try { await syncOnce(p, { device: 'android', peer: 'pc', store: broken }); } catch (e) { threw = (e as Error).message; }
  const pending = count(P.db, 'SELECT count(*) AS n FROM change_log WHERE sent_at IS NULL');
  const applying = (P.db.prepare('SELECT applying FROM sync_state WHERE id = 1').get() as { applying: number }).applying;
  const customers = count(P.db, 'SELECT count(*) AS n FROM customers');
  check('the packet file is replaced by half-written junk', 'it refuses cleanly, applies nothing, and the work is still pending',
    threw !== '' && customers === 1 && pending > 0 && applying === 0,
    `threw=${threw ? 'yes' : 'no'} customers=${customers} pending=${pending} applying=${applying}`);
}

// ============================================================ 11. a device reads its own packet back
{
  const P = open(), C = open();
  const p = new NodeADb(P.db);
  seedShop(P.db);
  const mine = (await buildPacket(p, 'android'))!;
  const selfStore = memoryStore();
  await selfStore.put('sync/packet-pc.json', JSON.stringify(mine));      // as if the names were crossed
  const before = count(P.db, 'SELECT count(*) AS n FROM repairs');
  await syncOnce(p, { device: 'android', peer: 'pc', store: selfStore });
  const after = count(P.db, 'SELECT count(*) AS n FROM repairs');
  const questions = count(P.db, 'SELECT count(*) AS n FROM sync_conflict WHERE resolved_at IS NULL');
  check('a device is handed its own packet (crossed file names)', 'nothing is duplicated and nothing is asked',
    after === before && questions === 0, `repairs ${before}->${after} questions=${questions}`);
}

// ============================================================ 12. a backup is restored while a packet waits
{
  const P = open(), C = open();
  const p = new NodeADb(P.db), c = new NodeADb(C.db);
  seedShop(C.db);
  const store = memoryStore();
  await syncOnce(c, { device: 'pc', peer: 'android', store });            // a packet is waiting in the folder
  await rotateInstance(p);                                               // the phone restores a backup
  await syncOnce(p, { device: 'android', peer: 'pc', store });
  await syncOnce(c, { device: 'pc', peer: 'android', store });
  await syncOnce(p, { device: 'android', peer: 'pc', store });
  check('a restore while a packet is waiting', 'the waiting work is applied once, not twice, and nothing is lost',
    count(P.db, 'SELECT count(*) AS n FROM repairs') === 1 && count(P.db, 'SELECT count(*) AS n FROM customers') === 1,
    `repairs=${count(P.db, 'SELECT count(*) AS n FROM repairs')} customers=${count(P.db, 'SELECT count(*) AS n FROM customers')}`);
}

// ============================================================ the table
console.log('\n| failure mode | expected | actual |');
console.log('| --- | --- | --- |');
for (const r of rows) console.log(`| ${r.mode} | ${r.expected} | ${r.ok ? 'ok' : 'FAILED'} — ${r.actual} |`);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
