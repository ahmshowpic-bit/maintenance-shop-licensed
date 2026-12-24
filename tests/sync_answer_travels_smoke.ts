// Run: npx tsx tests/sync_answer_travels_smoke.ts (from backend/)
//
// The state build 134 left behind, and what must never come back:
//
//  1. a question on a repair held every payment that pointed at it: the row sat in sync_deferred, invisible, while the
//     phone showed a smaller total. A question is about a field; a movement is an event that already happened.
//  2. the answer to a question never reached the other device: the answered row was written into the agreed baseline
//     before it was journaled, so the document carried no fields at all and the peer's copy of the question could
//     never close.
//  3. a tombstone arriving as a partial change wrote a losing local edit into the agreed baseline, so the owner's
//     later deliberate restore read as a fresh disagreement and the row stayed deleted on the other device.
//
// This proof starts from the exact stuck state (a real payment row parked in sync_deferred behind an open question,
// its change already marked applied so nothing re-delivers it), answers the question the way he would, and shows the
// money landing on both sides with the question closed.
import { makeWorld, claim, pairAndBootstrap, count, checker, type Device } from './protocol_harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { openConflicts, openConflictCount, resolveConflict } from '../backend/src/core/sync/conflicts';
import { pendingCount } from '../backend/src/core/database/changeLog';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name) VALUES ('محمد')");
await pc.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status, notes) VALUES (1,'DV-0001',1,1,90000,90000,'in_repair','الأول')");
await pc.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (2,'DV-0002',2,1,30000,30000,'in_repair')");
await pairAndBootstrap(pc, phone);
const tick = async (d: Device) => firestoreExchange(d.db, d.ctx);
const both = async () => { await tick(phone); await tick(pc); await tick(phone); await tick(pc); };
const payments = async (d: Device) => count(d.db, 'SELECT COUNT(*) AS n FROM repair_payments');
const total = async (d: Device) => count(d.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM repair_payments');
const deferred = async (d: Device) => count(d.db, 'SELECT COUNT(*) AS n FROM sync_deferred');

// ---- the two devices disagree about one repair's note: a question on each side, as his own decision says
await phone.db.run("UPDATE repairs SET notes = 'من الموبايل' WHERE device_code = 'DV-0001'");
await pc.db.run("UPDATE repairs SET notes = 'من الكومبيوتر' WHERE device_code = 'DV-0001'");
await tick(phone); await tick(pc); await tick(phone);
check('both devices ask about the note instead of overwriting it',
  (await openConflictCount(phone.db)) === 1 && (await openConflictCount(pc.db)) === 1,
  `phone=${await openConflictCount(phone.db)} pc=${await openConflictCount(pc.db)}`);
check('the question asks only about the note he changed',
  (await openConflicts(phone.db)).every((q) => q.fields.length === 1 && q.fields[0]!.column === 'notes'),
  JSON.stringify((await openConflicts(phone.db)).map((q) => q.fields.map((f) => f.column))));

// ---- the computer takes a payment while that question is open, and build 134 parked it on the phone
await pc.db.run("INSERT INTO repair_payments (repair_id, amount, paid_at, note) VALUES ((SELECT id FROM repairs WHERE device_code='DV-0001'),20000,'2026-12-20T10:00:00.000Z','تحصيل')");
await tick(pc);
const change = await pc.db.get<{ doc_id: string; seq: number; accepted_at: string; wire_json: string }>(
  "SELECT doc_id, seq, accepted_at, wire_json FROM change_log WHERE tbl = 'repair_payments' AND sent_at IS NOT NULL ORDER BY seq DESC LIMIT 1");
check('the computer published the payment and is waiting for the phone to take it',
  !!change?.doc_id && (await pendingCount(pc.db)) >= 1, JSON.stringify({ doc: change?.doc_id ?? null, pending: await pendingCount(pc.db) }));
const wire = JSON.parse(change!.wire_json) as Record<string, unknown> & { row: string; uid: string; base: string; changed: string; partial?: boolean; instance: string };
const parkedRow = {
  ...JSON.parse(wire.row) as Record<string, unknown>,
  __uid: wire.uid, __author: 'pc', __seq: change!.seq, __acceptedAt: change!.accepted_at,
  __base: wire.base ? JSON.parse(wire.base) : null,
  __changed: JSON.parse(wire.changed) as string[],
  __partial: wire.partial === true, __tbl: 'repair_payments',
};
// Exactly what 134's merge wrote: the row parked on the repair's question, and the change marked applied so no later
// exchange re-delivers it. This is the state his phone was left in, not a simulation of the merge.
const phoneRepair = (await phone.db.get<{ id: number }>("SELECT id FROM repairs WHERE device_code = 'DV-0001'"))!.id;
await phone.db.run("INSERT INTO sync_deferred (tbl, remote_id, parent_tbl, parent_local_id, row) VALUES ('repair_payments', ?, 'repairs', ?, ?)",
  Number((parkedRow as { id: number }).id), phoneRepair, JSON.stringify(parkedRow));
await phone.db.run('INSERT OR IGNORE INTO sync_applied_change (change_id, peer, instance, seq) VALUES (?, ?, ?, ?)',
  change!.doc_id, 'pc', wire.instance ?? '', change!.seq);
// No exchange yet: this is the state 134 left on his phone, money sitting where he cannot see it.
check('the stuck state is reproduced: the phone does not count the payment at all',
  (await payments(phone)) === 0 && (await payments(pc)) === 1 && (await deferred(phone)) === 1,
  `phone=${await payments(phone)} pc=${await payments(pc)} parked=${await deferred(phone)}`);

// ---- he answers the question on the computer: take the phone's note
const asked = (await openConflicts(pc.db)).find((q) => q.tbl === 'repairs');
await resolveConflict(pc.db, asked!.id, 'remote');
await both();

check('his answer closes the question on the other device too',
  (await openConflictCount(phone.db)) === 0 && (await openConflictCount(pc.db)) === 0,
  `phone=${await openConflictCount(phone.db)} pc=${await openConflictCount(pc.db)}`);
check('the parked payment lands on the phone and nothing stays parked',
  (await payments(phone)) === 1 && (await deferred(phone)) === 0 && (await deferred(pc)) === 0,
  JSON.stringify({ phone: await payments(phone), parked: await deferred(phone) }));
check('both devices count the same money for that repair',
  (await total(phone)) === 20000 && (await total(pc)) === 20000,
  `phone=${await total(phone)} pc=${await total(pc)}`);
check('the computer stops re-sending a payment the phone has taken',
  (await pendingCount(pc.db)) === 0, String(await pendingCount(pc.db)));
check('the note he decided is the one both devices show',
  (await phone.db.get<{ notes: string }>("SELECT notes FROM repairs WHERE device_code = 'DV-0001'"))?.notes === 'من الموبايل'
  && (await pc.db.get<{ notes: string }>("SELECT notes FROM repairs WHERE device_code = 'DV-0001'"))?.notes === 'من الموبايل');

// ---- and a new payment taken while a question is open lands at once, never parks
await phone.db.run("UPDATE repairs SET notes = 'ملاحظة تانية' WHERE device_code = 'DV-0001'");
await pc.db.run("UPDATE repairs SET notes = 'ملاحظة الكومبيوتر' WHERE device_code = 'DV-0001'");
await tick(phone); await tick(pc); await tick(phone);
check('a fresh disagreement asks again', (await openConflictCount(phone.db)) === 1);
await pc.db.run("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES ((SELECT id FROM repairs WHERE device_code='DV-0001'),15000,'2026-12-21T09:00:00.000Z')");
await both();
check('a payment taken while a question is open lands immediately on both',
  (await payments(phone)) === 2 && (await payments(pc)) === 2 && (await deferred(phone)) === 0,
  JSON.stringify({ phone: await payments(phone), pc: await payments(pc), parked: await deferred(phone) }));
check('and it is counted once on each side',
  (await total(phone)) === 35000 && (await total(pc)) === 35000,
  `phone=${await total(phone)} pc=${await total(pc)}`);

// ---- the two behaviours that already worked, still true
await phone.db.run("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES ((SELECT id FROM repairs WHERE device_code='DV-0002'),30000,'2026-12-22T08:00:00.000Z')");
await pc.db.run("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES ((SELECT id FROM repairs WHERE device_code='DV-0002'),30000,'2026-12-22T08:00:00.000Z')");
await both();
check('two genuine payments of the same amount, typed on the two devices, are both kept',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM repair_payments WHERE amount = 30000')) === 2
  && (await count(pc.db, 'SELECT COUNT(*) AS n FROM repair_payments WHERE amount = 30000')) === 2,
  `phone=${await count(phone.db, 'SELECT COUNT(*) AS n FROM repair_payments WHERE amount = 30000')} pc=${await count(pc.db, 'SELECT COUNT(*) AS n FROM repair_payments WHERE amount = 30000')}`);
await both();
check('and re-sending them lands each one once',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM repair_payments WHERE amount = 30000')) === 2
  && (await count(pc.db, 'SELECT COUNT(*) AS n FROM repair_payments WHERE amount = 30000')) === 2,
  `phone=${await count(phone.db, 'SELECT COUNT(*) AS n FROM repair_payments WHERE amount = 30000')} pc=${await count(pc.db, 'SELECT COUNT(*) AS n FROM repair_payments WHERE amount = 30000')}`);

// ---- a delete on one device and a restore on the other: the restore must survive
await pc.db.run("UPDATE repairs SET deleted_at = '2020-01-01T00:00:00.000Z' WHERE device_code = 'DV-0002'");
await both();
await phone.db.run("UPDATE repairs SET deleted_at = NULL, notes = 'رجعت قصدًا' WHERE device_code = 'DV-0002'");
await both();
check('a deliberate restore after seeing the delete brings the row back on both devices',
  (await count(pc.db, "SELECT COUNT(*) AS n FROM repairs WHERE device_code = 'DV-0002' AND deleted_at IS NULL")) === 1
  && (await pc.db.get<{ notes: string }>("SELECT notes FROM repairs WHERE device_code = 'DV-0002'"))?.notes === 'رجعت قصدًا',
  JSON.stringify(await pc.db.all("SELECT device_code, notes, deleted_at FROM repairs WHERE device_code = 'DV-0002'")));

await fake.close();
done();
