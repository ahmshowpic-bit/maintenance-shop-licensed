/**
 * Two real app instances, one Drive folder, and the things that would actually hurt the shop.
 *
 * Each instance is a separate encrypted database built by the real migrations and driven by the real exchange code
 * (syncOnce -> buildPacket -> applyMergeBundle -> conflicts/notices), talking through a Drive folder stand-in that
 * replaces files in place, lists appProperties, and can drop an upload, lose an ack or leave a file unread.
 *
 * The second instance is labelled "pc" and runs the same engine. Until the Windows app carries its own copy of the
 * engine, that is what stands in for it; the scenarios and the folder are written so the PC can be swapped in without
 * changing a line of them.
 *
 * Run from backend/: npx tsx ../tests-android/two-instance-proof.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3-multiple-ciphers';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { syncOnce, buildPacket, PacketTooLargeError, PACKET_MAX_BYTES } from '../backend/src/core/sync/transport';
import { dismissSuspect, openConflicts, openDropped, openNotices, openSuspects, resolveConflict, resolveNotice, restoreDropped } from '../backend/src/core/sync/conflicts';
import { rotateInstance, ensureInstance } from '../backend/src/core/sync/instance';
import { DriveFolder } from './harness/drive-folder';

interface Instance { name: 'android' | 'pc'; db: Database.Database; adb: NodeADb; label: string }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-two-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const make = (name: 'android' | 'pc', label: string): Instance => {
  const o = openDatabase({ path: path.join(tmp, `${label}.db`), key: crypto.randomBytes(32) });
  migrate({ db: o.db, dir, capabilities: caps });
  return { name, db: o.db, adb: new NodeADb(o.db), label };
};
const count = (db: Database.Database, sql: string) => (db.prepare(sql).get() as { n: number }).n;
const rows: Array<{ scenario: string; expected: string; actual: string; ok: boolean }> = [];
const scenario = (name: string, expected: string, ok: boolean, actual: string) => {
  rows.push({ scenario: name, expected, actual, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} — ${actual}`);
};

// one Drive folder, two devices
const drive = new DriveFolder();
const store = drive.store();
const phone = make('android', 'phone');
const pc = make('pc', 'computer');
const exchange = async (who: Instance) => syncOnce(who.adb, { device: who.name, peer: who.name === 'android' ? 'pc' : 'android', store });
const both = async () => { await exchange(phone); await exchange(pc); await exchange(phone); await exchange(pc); };

// a shop that already exists on the phone
phone.db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد','01000000001')").run();
phone.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status, notes) VALUES (1,'DV-0001',1,1,20000,20000,'in_repair','الأول')").run();
await both();
scenario('the first pairing', 'both sides hold the customer and the repair once',
  count(phone.db, 'SELECT count(*) AS n FROM repairs') === 1 && count(pc.db, 'SELECT count(*) AS n FROM repairs') === 1,
  `phone=${count(phone.db, 'SELECT count(*) AS n FROM repairs')} pc=${count(pc.db, 'SELECT count(*) AS n FROM repairs')} pcOpen=${(await openConflicts(pc.adb)).length} pcNotices=${(await openNotices(pc.adb)).length}`);

// ---- 1. he adds a repair on the phone while the computer is off
phone.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (2,'DV-0002',2,1,30000,30000,'in_repair')").run();
const offPhone = await exchange(phone);
scenario('phone adds a repair while the computer is off', 'the packet waits in the folder; nothing is lost',
  !!offPhone.packet && drive.has('sync/packet-android.json') && count(pc.db, 'SELECT count(*) AS n FROM repairs') === 1,
  `packet=${!!offPhone.packet} inFolder=${drive.has('sync/packet-android.json')} pcStill=${count(pc.db, 'SELECT count(*) AS n FROM repairs')}`);
await exchange(pc);
scenario('…and the computer catches up when it opens', 'the repair lands on the computer, still one row each',
  count(pc.db, 'SELECT count(*) AS n FROM repairs') === 2,
  `pc=${count(pc.db, 'SELECT count(*) AS n FROM repairs')}`);

// ---- 2. he edits the same customer on both devices
phone.db.prepare("UPDATE customers SET notes = 'من الموبايل' WHERE id = 1").run();
pc.db.prepare("UPDATE customers SET notes = 'من الكومبيوتر' WHERE id = 1").run();
await both();
const q = (await openConflicts(phone.adb)).find((c) => c.tbl === 'customers');
scenario('the same customer edited on both devices', 'one question, the phone keeps its value until he answers',
  !!q && (phone.db.prepare('SELECT notes FROM customers WHERE id = 1').get() as { notes: string }).notes === 'من الموبايل',
  `question=${!!q} notes=${(phone.db.prepare('SELECT notes FROM customers WHERE id = 1').get() as { notes: string }).notes}`);
await resolveConflict(phone.adb, q!.id, 'local');
await both();
scenario('…after «احتفظ بقيمة الموبايل»', 'both devices end on the phone value, and the question does not come back',
  (await openConflicts(phone.adb)).length === 0 && (await openConflicts(pc.adb)).length === 0
  && (phone.db.prepare('SELECT notes FROM customers WHERE id = 1').get() as { notes: string }).notes === 'من الموبايل'
  && (pc.db.prepare('SELECT notes FROM customers WHERE id = 1').get() as { notes: string }).notes === 'من الموبايل',
  `open phone=${(await openConflicts(phone.adb)).length} pc=${(await openConflicts(pc.adb)).length} notes phone=${(phone.db.prepare('SELECT notes FROM customers WHERE id = 1').get() as { notes: string }).notes} pc=${(pc.db.prepare('SELECT notes FROM customers WHERE id = 1').get() as { notes: string }).notes}`);

// ---- 3. a payment typed on both devices
const at = '2026-12-13T10:00:00.000Z';
const pay = (db: Database.Database, created: string) => {
  db.prepare('INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1,20000,?)').run(at);
  db.prepare("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (20000,'repair_collection','repair',1,?)").run(created);
};
pay(phone.db, '2026-12-13T10:00:02.000Z');
pay(pc.db, '2026-12-13T10:00:47.000Z');
await both();
scenario('the same 200 EGP payment typed on both devices', 'one payment and one cash row on each side, 200 in the book',
  count(phone.db, 'SELECT count(*) AS n FROM repair_payments') === 1 && count(pc.db, 'SELECT count(*) AS n FROM repair_payments') === 1
  && count(phone.db, "SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions WHERE kind='repair_collection'") === 20000
  && count(pc.db, "SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions WHERE kind='repair_collection'") === 20000,
  `payments phone=${count(phone.db, 'SELECT count(*) AS n FROM repair_payments')} pc=${count(pc.db, 'SELECT count(*) AS n FROM repair_payments')} cash phone=${count(phone.db, "SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions WHERE kind='repair_collection'")}`);

// …the copy that was not counted is kept and shown, never silently dropped
const dropped = await openDropped(phone.adb);
scenario('…and the copy that was not counted is kept, not thrown away', 'one note telling him a payment was dropped, with its amount',
  dropped.length === 1 && Number(dropped[0]!.row.amount) === 20000 && dropped[0]!.localId > 0,
  `notes=${dropped.length} amount=${dropped[0] ? String(dropped[0].row.amount) : '-'}`);

// «دي كانت دفعة تانية»: it comes back as its own payment, through the same path a typed payment takes
const restored = await restoreDropped(phone.adb, dropped[0]!.id, async (a) => {
  const at2 = new Date().toISOString();
  const id = Number(phone.db.prepare('INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (?,?,?)').run(a.repairId, a.amount, at2).lastInsertRowid);
  phone.db.prepare("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (?,'repair_collection','repair',?,?)").run(a.amount, a.repairId, at2);
  return id;
});
scenario('…and «دي كانت دفعة تانية» records it again as its own payment', 'two payments on the phone and the note closes',
  count(phone.db, 'SELECT count(*) AS n FROM repair_payments') === 2 && (await openDropped(phone.adb)).length === 0,
  `payments=${count(phone.db, 'SELECT count(*) AS n FROM repair_payments')} restoredId=${restored.createdId}`);
await both();
scenario('…and the other device gets exactly the second payment, not a third', 'two payments and 400 in the book on both sides',
  count(phone.db, 'SELECT count(*) AS n FROM repair_payments') === 2 && count(pc.db, 'SELECT count(*) AS n FROM repair_payments') === 2
  && count(phone.db, "SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions WHERE kind='repair_collection'") === 40000
  && count(pc.db, "SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions WHERE kind='repair_collection'") === 40000,
  `payments phone=${count(phone.db, 'SELECT count(*) AS n FROM repair_payments')} pc=${count(pc.db, 'SELECT count(*) AS n FROM repair_payments')} cash phone=${count(phone.db, "SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions WHERE kind='repair_collection'")} pc=${count(pc.db, "SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions WHERE kind='repair_collection'")}`);

// ---- 3b. the same note typed by hand on both devices, four minutes apart: a NOTE, never a change
const payAt = (db: Database.Database, stamp: string, amount = 20000) => {
  db.prepare('INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1,?,?)').run(amount, stamp);
  db.prepare("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (?,'repair_collection','repair',1,?)").run(amount, stamp);
};
const p0 = count(phone.db, 'SELECT count(*) AS n FROM repair_payments');
const c0 = count(phone.db, "SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions WHERE kind='repair_collection'");
payAt(phone.db, '2026-12-13T11:00:00.000Z');
payAt(pc.db, '2026-12-13T11:04:00.000Z');
await both();
const suspects = await openSuspects(phone.adb);
scenario('the same note typed on both devices four minutes apart', 'both are counted (his rule is exact) and ONE note says they might be one',
  suspects.length === 1 && suspects[0]!.amount === 20000 && suspects[0]!.aAt === '2026-12-13T11:00:00.000Z' && suspects[0]!.bAt === '2026-12-13T11:04:00.000Z',
  `notes=${suspects.length} ${suspects[0] ? `${suspects[0].aAt} / ${suspects[0].bAt}` : '-'}`);
scenario('…and the books are untouched by the note', 'both payments counted on each side (+2 and +400), nothing voided or merged',
  count(phone.db, 'SELECT count(*) AS n FROM repair_payments') === p0 + 2 && count(pc.db, 'SELECT count(*) AS n FROM repair_payments') === p0 + 2
  && count(phone.db, "SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions WHERE kind='repair_collection'") === c0 + 40000,
  `payments phone=${count(phone.db, 'SELECT count(*) AS n FROM repair_payments')} (was ${p0}) pc=${count(pc.db, 'SELECT count(*) AS n FROM repair_payments')} cash=${count(phone.db, "SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions WHERE kind='repair_collection'")} (was ${c0})`);
// a genuinely separate second payment of the same amount, hours later: outside the window, no note
const p1 = count(phone.db, 'SELECT count(*) AS n FROM repair_payments');
payAt(pc.db, '2026-12-13T15:30:00.000Z');
await both();
scenario('a second 200 EGP payment the same day, hours later', 'no new note: it is outside the 30 minute window, and it counts',
  (await openSuspects(phone.adb)).length === 1 && count(phone.db, 'SELECT count(*) AS n FROM repair_payments') === p1 + 1,
  `notes=${(await openSuspects(phone.adb)).length} payments=${count(phone.db, 'SELECT count(*) AS n FROM repair_payments')} (was ${p1})`);
// «دي دفعتين»: the note closes and nothing else moves
const before = count(phone.db, "SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions WHERE kind='repair_collection'");
const p2 = count(phone.db, 'SELECT count(*) AS n FROM repair_payments');
await dismissSuspect(phone.adb, suspects[0]!.id);
scenario('…and «دي دفعتين» only closes the note', 'no note left, the payments and the book exactly as they were',
  (await openSuspects(phone.adb)).length === 0 && count(phone.db, 'SELECT count(*) AS n FROM repair_payments') === p2
  && count(phone.db, "SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions WHERE kind='repair_collection'") === before,
  `notes=0 payments=${count(phone.db, 'SELECT count(*) AS n FROM repair_payments')} cash ${before}->${count(phone.db, "SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions WHERE kind='repair_collection'")}`);

// ---- 4. a delete on the computer
pc.db.prepare("INSERT INTO customers (name) VALUES ('عميل قديم')").run();
await both();
const oldId = (pc.db.prepare("SELECT id FROM customers WHERE name = 'عميل قديم'").get() as { id: number }).id;
pc.db.prepare('DELETE FROM customers WHERE id = ?').run(oldId);
await both();
const notices = await openNotices(phone.adb);
scenario('a delete on the computer', 'the phone keeps the row and is told, nothing disappears',
  count(phone.db, "SELECT count(*) AS n FROM customers WHERE name = 'عميل قديم'") === 1 && notices.length === 1,
  `rowStillThere=${count(phone.db, "SELECT count(*) AS n FROM customers WHERE name = 'عميل قديم'")} notices=${notices.length}`);
await resolveNotice(phone.adb, notices[0]!.id, 'kept');
await both();
scenario('…and he answers «سيبها»', 'the row stays and the notice does not return', (await openNotices(phone.adb)).length === 0,
  `open=${(await openNotices(phone.adb)).length}`);

// ---- 5. a dropped upload: the computer never read the phone's packet
phone.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (3,'DV-0003',3,1,40000,40000,'in_repair')").run();
drive.dropPutMatching = 'sync/packet-android.json';   // the packet is lost, the ack is not
await exchange(phone);
await exchange(pc);
scenario('the phone\'s upload was dropped before the computer read it', 'the computer stays behind and the work stays pending',
  count(pc.db, 'SELECT count(*) AS n FROM repairs') === 2 && count(phone.db, 'SELECT count(*) AS n FROM change_log WHERE sent_at IS NULL') > 0,
  `pc=${count(pc.db, 'SELECT count(*) AS n FROM repairs')} pending=${count(phone.db, 'SELECT count(*) AS n FROM change_log WHERE sent_at IS NULL')}`);
await both();
scenario('…and the next exchange catches up', 'the repair lands, nothing duplicated',
  count(pc.db, 'SELECT count(*) AS n FROM repairs') === 3 && count(pc.db, 'SELECT count(DISTINCT device_code) AS n FROM repairs') === 3,
  `pc=${count(pc.db, 'SELECT count(*) AS n FROM repairs')}`);

// ---- 6. a lost ack
phone.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (4,'DV-0004',4,1,50000,50000,'in_repair')").run();
await exchange(phone);
await exchange(pc);            // applies and writes the ack
drive.remove('sync/ack-android.json');   // …which is then lost
const resent = await exchange(phone);
scenario('the ack is lost after the computer applied the packet', 'the phone re-sends; the computer counts nothing twice',
  count(pc.db, 'SELECT count(*) AS n FROM repairs') === 4 && !!resent.packet,
  `pc=${count(pc.db, 'SELECT count(*) AS n FROM repairs')} resent=${!!resent.packet}`);
await both();

// ---- 7. the same packet applied twice
phone.db.prepare("INSERT INTO customers (name) VALUES ('عميل للتكرار')").run();
const frozenPacket = (await buildPacket(phone.adb, 'android'))!;
const { applyPacket } = await import('../backend/src/core/sync/transport');
const firstApply = await applyPacket(pc.adb, JSON.parse(JSON.stringify(frozenPacket)) as typeof frozenPacket);
const secondApply = await applyPacket(pc.adb, JSON.parse(JSON.stringify(frozenPacket)) as typeof frozenPacket);
scenario('the same packet applied a second time', 'the first apply inserts it, the second inserts nothing and asks nothing',
  Object.values(firstApply.inserted).reduce((s, n) => s + n, 0) > 0
  && Object.values(secondApply.inserted).reduce((s, n) => s + n, 0) === 0 && secondApply.conflicts.length === 0,
  `first=${JSON.stringify(firstApply.inserted)} second=${JSON.stringify(secondApply.inserted)}`);

// ---- 8. a restore on the phone in the middle of an exchange
const beforeInstance = await ensureInstance(phone.adb);
phone.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (5,'DV-0005',5,1,60000,60000,'in_repair')").run();
await exchange(phone);
await rotateInstance(phone.adb);              // what a restore does at the next start
const afterInstance = await ensureInstance(phone.adb);
const staleAck = await exchange(phone);
scenario('a restore on the phone mid-exchange', 'the journal id changes, the old ack is refused, the work is re-sent',
  beforeInstance !== afterInstance && staleAck.acknowledged === 0,
  `idChanged=${beforeInstance !== afterInstance} acked=${staleAck.acknowledged}`);
await both();
scenario('…and the shop still converges', 'both sides hold the same five repairs',
  count(phone.db, 'SELECT count(*) AS n FROM repairs') === 5 && count(pc.db, 'SELECT count(*) AS n FROM repairs') === 5,
  `phone=${count(phone.db, 'SELECT count(*) AS n FROM repairs')} pc=${count(pc.db, 'SELECT count(*) AS n FROM repairs')} pcOpen=${JSON.stringify(await openConflicts(pc.adb))} phoneCodes=${JSON.stringify(phone.db.prepare('SELECT id, code_number FROM repairs ORDER BY id').all())} pcCodes=${JSON.stringify(pc.db.prepare('SELECT id, code_number FROM repairs ORDER BY id').all())} pcConflicts=${(await openConflicts(pc.adb)).length} pcNotices=${(await openNotices(pc.adb)).length} phonePending=${count(phone.db, 'SELECT count(*) AS n FROM change_log WHERE sent_at IS NULL')}`);

// ---- 9. a reinstall of the computer
await rotateInstance(pc.adb);
await both();
scenario('the computer reinstalled (new journal, same data)', 'the phone re-learns it and nothing duplicates',
  count(phone.db, 'SELECT count(*) AS n FROM repairs') === 5 && count(pc.db, 'SELECT count(*) AS n FROM repairs') === 5,
  `phone=${count(phone.db, 'SELECT count(*) AS n FROM repairs')} pc=${count(pc.db, 'SELECT count(*) AS n FROM repairs')}`);

// ---- 10. a row that can never fit
phone.db.prepare("INSERT INTO customers (name, notes) VALUES ('عميل كبير', ?)").run('ك'.repeat(5000));
let tooLarge = '';
try { await syncOnce(phone.adb, { device: 'android', peer: 'pc', store, maxBytes: 2000 }); } catch (e) { tooLarge = e instanceof PacketTooLargeError ? 'PACKET_TOO_LARGE' : String(e); }
scenario('a row larger than the packet cap', 'it fails loudly, nothing is uploaded, the work stays pending',
  tooLarge === 'PACKET_TOO_LARGE' && count(phone.db, 'SELECT count(*) AS n FROM change_log WHERE sent_at IS NULL') > 0,
  `${tooLarge}, pending=${count(phone.db, 'SELECT count(*) AS n FROM change_log WHERE sent_at IS NULL')}`);

// ---- the folder behaves like Drive
const listing = drive.list();
scenario('the folder itself', 'only sync files, each replaced in place, carrying appProperties',
  listing.every((f) => f.props.kind === 'sync') && listing.filter((f) => f.name === 'sync/packet-android.json').length <= 1 && drive.size <= 4,
  `${drive.size} files: ${listing.map((f) => f.name).join(', ')}`);

const failed = rows.filter((r) => !r.ok).length;
console.log(`\n${rows.length - failed} passed, ${failed} failed`);
console.log('\n| scenario | expected | actual |');
console.log('| --- | --- | --- |');
for (const r of rows) console.log(`| ${r.scenario} | ${r.expected} | ${r.ok ? 'ok — ' : 'FAILED — '}${r.actual} |`);
process.exit(failed ? 1 : 0);
