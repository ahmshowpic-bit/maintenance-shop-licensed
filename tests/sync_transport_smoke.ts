/**
 * LEGACY packet library (transport.ts): no production caller since Drive sync was removed — Drive is backup
 * only and the live exchange is Firestore protocol 2 (sync_protocol2_smoke). Kept as a merge-semantics driver:
 * what leaves, what lands, what is acknowledged, and what happens when the same packet arrives twice or both
 * devices changed the same field (first published wins, loser review-logged, no owner question).
 * Run from backend/: npx tsx ../tests-android/transport-proof.ts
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
import { buildPacket, applyPacket, syncOnce, memoryStore, type SyncPacket } from '../backend/src/core/sync/transport';
import { openConflicts, resolveConflict } from '../backend/src/core/sync/conflicts';
import { openReview } from '../backend/src/core/sync/merge';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-transport-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const openDb = (n: string) => { const o = openDatabase({ path: path.join(tmp, n), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return o; };
const A = openDb('phone.db'); const B = openDb('pc.db');
const a = new NodeADb(A.db); const b = new NodeADb(B.db);
const count = (db: Database.Database, sql: string, ...p: unknown[]) => (db.prepare(sql).get(...(p as never[])) as { n: number }).n;
const store = memoryStore();

// ---- what the phone did leaves as a packet: the changed rows and what they point at -------------------------------
A.db.prepare("INSERT INTO customers (name) VALUES ('محمد')").run();
A.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (1,'DV-0001',1,1,20000,20000,'in_repair')").run();
A.db.prepare('INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1,20000,\'2026-12-13T10:00:00.000Z\')').run();
A.db.prepare("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (20000,'repair_collection','repair',1,'2026-12-13T10:00:00.000Z')").run();

const packet = (await buildPacket(a, 'phone'))!;
check('the packet names the device and covers the journal it read', packet.device === 'phone' && packet.throughSeq > 0, `throughSeq=${packet.throughSeq}`);
check('it carries the repair he took and the payment', (packet.rows.repairs?.length ?? 0) === 1 && (packet.rows.repair_payments?.length ?? 0) === 1);
check('it carries the customer the repair points at, without being asked', (packet.rows.customers?.length ?? 0) === 1);
check('it carries the cash row and the repair it refers to (polymorphic ref)', (packet.rows.capital_transactions?.length ?? 0) === 1 && (packet.rows.repairs?.length ?? 0) === 1);
check('it is a difference, not the whole database', !packet.rows.items && !packet.rows.supplier_purchases && !packet.rows.categories, JSON.stringify(Object.keys(packet.rows)));
check('every row in it carries its identity', [...(packet.rows.repairs ?? []), ...(packet.rows.customers ?? [])].every((r) => typeof r.__uid === 'string' && r.__uid.length > 0));

// ---- the exchange ------------------------------------------------------------------------------------------------
const first = await syncOnce(a, { device: 'phone', peer: 'computer', store });
check('the phone leaves its packet for the computer', first.sent >= 4 && !!store.files['sync/packet-phone.json'], `sent=${first.sent}`);
check('and does not call it delivered before the computer says so', (await pendingChanges(a)).length > 0);

const second = await syncOnce(b, { device: 'computer', peer: 'phone', store });
check('the computer applies it: one repair, one payment, one cash row', !!second.applied
  && count(B.db, 'SELECT count(*) AS n FROM repairs') === 1
  && count(B.db, 'SELECT count(*) AS n FROM repair_payments') === 1
  && count(B.db, 'SELECT count(*) AS n FROM capital_transactions') === 1);
check('and answers with an ack for the phone', !!store.files['sync/ack-phone.json']);
check('the rows it applied are not queued back to the phone', (await pendingChanges(b)).length === 0);

const third = await syncOnce(a, { device: 'phone', peer: 'computer', store });
check('the phone takes the ack and stops treating those rows as pending', third.acknowledged >= 4 && (await pendingChanges(a)).length === 0, `acked=${third.acknowledged} pending=${(await pendingChanges(a)).length}`);
check('with nothing new to say, it leaves no second packet', third.packet === null && third.sent === 0);

// ---- gate 1: the same packet twice -------------------------------------------------------------------------------
const again = await applyPacket(b, packet);
check('applying the same packet again inserts nothing', Object.values(again.inserted).reduce((s, n) => s + n, 0) === 0, JSON.stringify(again.inserted));
check('the shop still has one of each row', count(B.db, 'SELECT count(*) AS n FROM repairs') === 1 && count(B.db, 'SELECT count(*) AS n FROM repair_payments') === 1);
check('the repair is still not paid twice', count(B.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM repair_payments') === 20000);

// ---- a change on the computer comes back to the phone ------------------------------------------------------------
B.db.prepare("UPDATE repairs SET labor_cost = 25000, total = 25000, updated_by = 'المدير' WHERE id = 1").run();
check('the edit is in the computer journal', (await pendingChanges(b)).length >= 1);
await syncOnce(b, { device: 'computer', peer: 'phone', store });
const backToPhone = await syncOnce(a, { device: 'phone', peer: 'computer', store });
check('the phone applies the computer edit', !!backToPhone.applied && (A.db.prepare('SELECT labor_cost FROM repairs WHERE id = 1').get() as { labor_cost: number }).labor_cost === 25000);
check('and it is still one repair, not a copy', count(A.db, 'SELECT count(*) AS n FROM repairs') === 1);
check('the phone does not queue it back as its own change', (await pendingChanges(a)).length === 0);

// ---- gate 2: both devices edit the same field from the same base -----------------------------------------------
// A field both devices changed is a question, never a silent replacement: the phone keeps his value, the computer
// keeps its own, and his answer settles it on both. (DV-0156: his edit vanished with no chooser on screen.)
A.db.prepare("UPDATE repairs SET notes = 'الشاشة اتغيرت' WHERE id = 1").run();
B.db.prepare("UPDATE repairs SET notes = 'الشاشة والبطارية' WHERE id = 1").run();
await syncOnce(b, { device: 'computer', peer: 'phone', store });
await syncOnce(a, { device: 'phone', peer: 'computer', store });
await syncOnce(b, { device: 'computer', peer: 'phone', store });
const notesOf = (db: Database.Database) => (db.prepare('SELECT notes FROM repairs WHERE id = 1').get() as { notes: string }).notes;
const open = await openConflicts(a);
check('the same-field edit asks instead of choosing', open.length === 1 && open[0]!.reason === 'changed-here',
  JSON.stringify(open.map((x) => [x.tbl, x.reason])));
check('the phone keeps his own value and the computer keeps its own',
  notesOf(A.db) === 'الشاشة اتغيرت' && notesOf(B.db) === 'الشاشة والبطارية', `phone=${notesOf(A.db)} pc=${notesOf(B.db)}`);
if (open[0]) await resolveConflict(a, open[0].id, 'remote');   // he answers on the phone: take the computer's version
await syncOnce(a, { device: 'phone', peer: 'computer', store });
await syncOnce(b, { device: 'computer', peer: 'phone', store });
check('his answer puts one value on both devices', notesOf(A.db) === 'الشاشة والبطارية' && notesOf(B.db) === 'الشاشة والبطارية',
  `phone=${notesOf(A.db)} pc=${notesOf(B.db)}`);
const review = await openReview(a);
check('nothing was silently overwritten: no review entry for the field he was asked about',
  !review.some((e) => e.column === 'notes'), JSON.stringify(review.map((e) => [e.column, e.kept, e.lost])));

// ---- a real delete is named, never repeated here -----------------------------------------------------------------
A.db.prepare("INSERT INTO customers (name) VALUES ('عميل تجربة')").run();
await syncOnce(a, { device: 'phone', peer: 'computer', store });
await syncOnce(b, { device: 'computer', peer: 'phone', store });
check('the extra customer reached the computer', count(B.db, 'SELECT count(*) AS n FROM customers') === 2);
A.db.prepare("DELETE FROM customers WHERE name = 'عميل تجربة'").run();
await syncOnce(a, { device: 'phone', peer: 'computer', store });
const afterDelete = await syncOnce(b, { device: 'computer', peer: 'phone', store });
check('the computer is told of the delete', !!afterDelete.applied && afterDelete.applied.skipped.some((s) => s.why.startsWith('deleted on the other device')), JSON.stringify(afterDelete.applied?.skipped));
check('and the tombstone is applied there, not left for him to decide',
  count(B.db, 'SELECT count(*) AS n FROM customers WHERE deleted_at IS NULL') === 1
  && count(B.db, 'SELECT count(*) AS n FROM customers') === 2);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
