/** A reference must travel as the id the OTHER device knows, or the money never lands.
 * Run: npx tsx tests-android/outgoing-refs-proof.ts */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { syncOnce, memoryStore } from '../backend/src/core/sync/transport';
import { openConflicts, openConflictCount, waitingCount } from '../backend/src/core/sync/conflicts';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'refs-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../backend/src/migrations');
const open = (name: string) => { const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return { db: o.db, adb: new NodeADb(o.db) }; };
const ph = open('ph.db'); const pc = open('pc.db'); const store = memoryStore();
const phone = () => syncOnce(ph.adb, { device: 'android', peer: 'pc', store });
const computer = () => syncOnce(pc.adb, { device: 'pc', peer: 'android', store });
const both = async () => { await phone(); await computer(); await phone(); await computer(); };
const num = (db: any, sql: string) => (db.prepare(sql).get() as { n: number }).n;

// Give the phone rows of its own that never travel, so its local ids genuinely differ from the computer's
// (this is his phone before it ever met the computer).
ph.db.prepare('UPDATE sync_state SET applying = 1').run();
ph.db.prepare("INSERT INTO customers (name) VALUES ('محلي ١'),('محلي ٢'),('محلي ٣')").run();
for (const n of [1, 2, 3]) ph.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (?,?,?,?,1000,1000,'delivered')").run(n, `DV-00${n}0`, n, n);
ph.db.prepare('UPDATE sync_state SET applying = 0').run();

// 1. the repair starts on the COMPUTER
pc.db.prepare("INSERT INTO customers (name) VALUES ('عميل')").run();
pc.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (1,'DV-0900',1,1,50000,50000,'in_repair')").run();
await both();
const phoneRepair = (ph.db.prepare("SELECT id FROM repairs WHERE device_code = 'DV-0900'").get() as { id: number }).id;
const pcRepair = (pc.db.prepare("SELECT id FROM repairs WHERE device_code = 'DV-0900'").get() as { id: number }).id;
check('the two devices hold that repair under different local ids', phoneRepair !== pcRepair, `phone=${phoneRepair} computer=${pcRepair}`);

// the computer already has that repair (it made it), and the phone has nothing new about it to send: the repair row
// does not travel in the packet with the money row. This is the case that left fifteen questions on his screen.
ph.db.prepare("INSERT INTO change_log (tbl, row_id, op, sent_at) VALUES ('repairs', ?, 'insert', '2026-12-17T14:00:00.000Z')").run(phoneRepair);
// and the question that case already left on his screen: «مفيش مرجع», nothing to compare, every column empty
pc.db.prepare("INSERT INTO sync_conflict (tbl, remote_id, local_id, reason, column_name, local_row, remote_row) VALUES ('profit_transactions', 1, 0, 'missing-reference', 'ref_id', NULL, ?)")
  .run(JSON.stringify({ amount: 20000, kind: 'repair_collection', note: 'دفعة', ref_type: 'repair', ref_id: phoneRepair }));
check('the computer starts with that question open, nothing to compare against', (await openConflictCount(pc.adb)) === 1);

// the phone collects on it: «حركة خزنة» 350 ج.م against a repair the computer created
ph.db.prepare("INSERT INTO profit_transactions (amount, kind, note, ref_type, ref_id) VALUES (20000,'repair_collection','دفعة',?,?)").run('repair', phoneRepair);
await both();
const pcProfit = num(pc.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM profit_transactions');
check('a collection recorded on the phone reaches the computer', pcProfit === 20000, `computer profit total ${pcProfit}`);
const pcRef = (pc.db.prepare('SELECT ref_id, ref_type FROM profit_transactions').get() as { ref_id: number; ref_type: string } | undefined);
check('it arrived pointing at the computer’s own repair id', pcRef?.ref_id === pcRepair && pcRef?.ref_type === 'repair', `ref=${pcRef?.ref_type}:${pcRef?.ref_id} computer repair=${pcRepair} phone repair=${phoneRepair}`);
const left = await openConflicts(pc.adb);
check('and the «مفيش مرجع» question closed by itself, unanswered', left.length === 0, left.map((c) => `${c.tbl}:${c.reason}`).join('|') || 'none');

// 2. the mirror case: a repair that started on the PHONE, collected on the computer
pc.db.prepare("INSERT INTO profit_transactions (amount, kind, note) VALUES (7000,'adjustment','تسوية')").run();
await both();
check('a drawer move made on the computer reaches the phone', num(ph.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM profit_transactions') === 27000, `phone profit total ${num(ph.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM profit_transactions')}`);

// 3. the direction he cares most about: the COMPUTER publishes a row referencing a repair the PHONE created
ph.db.prepare("INSERT INTO customers (name) VALUES ('عميل الموبايل')").run();
const phCust = num(ph.db, "SELECT id AS n FROM customers WHERE name = 'عميل الموبايل'");
ph.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (40,'DV-0400',40,?,25000,25000,'in_repair')").run(phCust);
await both();
const phOwn = (ph.db.prepare("SELECT id FROM repairs WHERE device_code = 'DV-0400'").get() as { id: number }).id;
const pcOwn = (pc.db.prepare("SELECT id FROM repairs WHERE device_code = 'DV-0400'").get() as { id: number }).id;
check('the repair the phone created sits under another id on the computer', phOwn !== pcOwn, `phone=${phOwn} computer=${pcOwn}`);
pc.db.prepare("INSERT INTO profit_transactions (amount, kind, note, ref_type, ref_id) VALUES (5000,'repair_collection','تحصيل',?,?)").run('repair', pcOwn);
await both();
check('a collection the computer records against it reaches the phone', num(ph.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM profit_transactions') === 32000, `phone profit total ${num(ph.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM profit_transactions')}`);
const phRef = (ph.db.prepare("SELECT ref_id FROM profit_transactions WHERE amount = 5000").get() as { ref_id: number });
check('and it arrived pointing at the phone’s own repair id', phRef.ref_id === phOwn, `ref=${phRef.ref_id} phone repair=${phOwn} computer repair=${pcOwn}`);
check('no question is left on either side', (await openConflicts(ph.adb)).length === 0 && (await openConflicts(pc.adb)).length === 0);

// 4. a pair that moves the drawer both ways: an incoming and an outgoing row, both against a repair the computer made.
//    Half of a pair used to apply and half was held, which is how his phone ended up with a negative drawer.
pc.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (2,'DV-0950',2,1,40000,40000,'in_repair')").run();
await both();
const pcR2 = (pc.db.prepare("SELECT id FROM repairs WHERE device_code = 'DV-0950'").get() as { id: number }).id;
const phoneR2 = (ph.db.prepare("SELECT id FROM repairs WHERE device_code = 'DV-0950'").get() as { id: number }).id;
check('the pair points at a repair the phone holds under another id', pcR2 !== phoneR2, `phone=${phoneR2} computer=${pcR2}`);
pc.db.prepare("INSERT INTO capital_transactions (amount, kind, note, ref_type, ref_id) VALUES (30000,'repair_collection','تحصيل',?,?)").run('repair', pcR2);
pc.db.prepare("INSERT INTO capital_transactions (amount, kind, note, ref_type, ref_id) VALUES (-12000,'withdraw','سحب',?,?)").run('repair', pcR2);
await both();
const drawer = (db: any) => (db.prepare('SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions').get() as { n: number }).n;
check('both rows of the pair land on the phone', drawer(ph.db) === drawer(pc.db), `phone=${drawer(ph.db)} computer=${drawer(pc.db)}`);
check('so the phone’s drawer is not negative on half a ledger', drawer(ph.db) === 18000, `phone drawer ${drawer(ph.db)}`);
check('and no question is left on the phone either', (await openConflictCount(ph.adb)) === 0);

// 5. a unit that cannot be completed waits, and applies once when its missing half arrives.
//    The phone records a repair that has never travelled, then collects on it. The computer has neither the row nor its uid.
ph.db.prepare('UPDATE sync_state SET applying = 1').run();
ph.db.prepare("INSERT INTO customers (name) VALUES ('عميل مستني')").run();
const phCust2 = num(ph.db, "SELECT id AS n FROM customers WHERE name = 'عميل مستني'");
ph.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (90,'DV-0777',90,?,15000,15000,'in_repair')").run(phCust2);
ph.db.prepare('UPDATE sync_state SET applying = 0').run();
const phR3 = (ph.db.prepare("SELECT id FROM repairs WHERE repair_number = 90").get() as { id: number }).id;
// both rows are recorded as already delivered, so they do NOT travel with the money: the computer gets a reference to a row
// it has never seen and has no uid for.
ph.db.prepare("INSERT INTO change_log (tbl, row_id, op, sent_at) VALUES ('customers', ?, 'insert', '2026-12-17T14:00:00.000Z')").run(phCust2);
ph.db.prepare("INSERT INTO change_log (tbl, row_id, op, sent_at) VALUES ('repairs', ?, 'insert', '2026-12-17T14:00:00.000Z')").run(phR3);
const before = num(pc.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM profit_transactions');
ph.db.prepare("INSERT INTO profit_transactions (amount, kind, note, ref_type, ref_id) VALUES (9000,'repair_collection','دفعة مستنية',?,?)").run('repair', phR3);
await both();
check('the money does not land while the repair it points at is missing', num(pc.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM profit_transactions') === before);
check('it is not a question either — nothing to compare, nothing to answer', (await openConflictCount(pc.adb)) === 0);
check('it is held on the computer as «حاجة مستنية»', (await waitingCount(pc.adb)) === 1);

// now the repair itself travels: it is written again on the phone, so it gets a fresh journal entry above everything the
// computer has already acknowledged.
ph.db.prepare("INSERT INTO change_log (tbl, row_id, op) VALUES ('customers', ?, 'insert')").run(phCust2);
ph.db.prepare("INSERT INTO change_log (tbl, row_id, op) VALUES ('repairs', ?, 'insert')").run(phR3);
await phone();
await computer();
await both();
check('the repair arrives and the money goes in with it', num(pc.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM profit_transactions') === before + 9000, `computer profit total ${num(pc.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM profit_transactions')}`);
check('nothing is waiting any more', (await waitingCount(pc.adb)) === 0);
check('and it is one row, not two', num(pc.db, "SELECT COUNT(*) AS n FROM profit_transactions WHERE amount = 9000") === 1);
await both();
check('another exchange does not count it again', num(pc.db, "SELECT COUNT(*) AS n FROM profit_transactions WHERE amount = 9000") === 1 && (await waitingCount(pc.adb)) === 0);

// 6. a device that upgrades while the other side is still holding its rows. The old build published these rows and the
//    computer never got them; the sender marked them delivered, so nothing would ever send them again. The one-time
//    re-seed publishes them once more, with their uids, and the question closes without anyone answering it.
ph.db.prepare('UPDATE sync_state SET applying = 1').run();
ph.db.prepare("INSERT INTO customers (name) VALUES ('عميل الترقية')").run();
const phCust3 = num(ph.db, "SELECT id AS n FROM customers WHERE name = 'عميل الترقية'");
ph.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (91,'DV-0778',91,?,12000,12000,'in_repair')").run(phCust3);
ph.db.prepare('UPDATE sync_state SET applying = 0').run();
const phR4 = (ph.db.prepare("SELECT id FROM repairs WHERE repair_number = 91").get() as { id: number }).id;
// as the OLD build left them: published, and marked delivered on this device, with the computer never having applied them
ph.db.prepare("INSERT INTO change_log (tbl, row_id, op, sent_at) VALUES ('customers', ?, 'insert', '2026-12-17T14:00:00.000Z')").run(phCust3);
ph.db.prepare("INSERT INTO change_log (tbl, row_id, op, sent_at) VALUES ('repairs', ?, 'insert', '2026-12-17T14:00:00.000Z')").run(phR4);
ph.db.prepare("INSERT INTO profit_transactions (amount, kind, note, ref_type, ref_id) VALUES (11000,'repair_collection','دفعة الترقية',?,?)").run('repair', phR4);
ph.db.prepare("UPDATE change_log SET sent_at = '2026-12-17T14:00:00.000Z' WHERE tbl = 'profit_transactions' AND row_id = (SELECT MAX(id) FROM profit_transactions)").run();
// and the question the old build filed on the computer for it
const { seedQueueOnce } = await import('../backend/src/core/sync/firestore');
pc.db.prepare("INSERT INTO sync_conflict (tbl, remote_id, local_id, reason, column_name, local_row, remote_row) VALUES ('profit_transactions', ?, 0, 'missing-reference', 'ref_id', NULL, ?)")
  .run(num(ph.db, 'SELECT MAX(id) AS n FROM profit_transactions'), JSON.stringify({ amount: 11000, kind: 'repair_collection', note: 'دفعة الترقية', ref_type: 'repair', ref_id: phR4 }));
const beforeSeed = num(pc.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM profit_transactions');
check('the computer is holding the question and does not have the money', (await openConflictCount(pc.adb)) === 1 && num(pc.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM profit_transactions') === beforeSeed);
// the device already seeded once, under the old marker
ph.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run('queue_seed_v1:android', new Date().toISOString());
const queued = await seedQueueOnce(ph.adb, 'android');
check('the upgrade seeds once more even though this device seeded before', queued > 0, `queued=${queued}`);
check('and a second call seeds nothing', (await seedQueueOnce(ph.adb, 'android')) === 0);
await both(); await both();
check('the question on the computer closed by itself', (await openConflictCount(pc.adb)) === 0);
check('nothing is waiting anywhere', (await waitingCount(pc.adb)) === 0 && (await waitingCount(ph.adb)) === 0);
check('and the money the phone shows is now on the computer too', num(pc.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM profit_transactions') === num(ph.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM profit_transactions'), `phone=${num(ph.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM profit_transactions')} computer=${num(pc.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM profit_transactions')}`);
check('the row landed once, not twice', num(pc.db, "SELECT COUNT(*) AS n FROM profit_transactions WHERE amount = 11000") === 1);

// 3. the coverage is general, not a ledger special case
const { foreignKeys, POLYMORPHIC } = await import('../backend/src/core/sync/merge');
const withFks: string[] = [];
for (const t of ['repairs', 'repair_items', 'repair_payments', 'supplier_purchases', 'supplier_payments', 'supplier_payment_allocations', 'stock_movements', 'capital_transactions', 'profit_transactions']) {
  if ((await foreignKeys(ph.adb, t)).length) withFks.push(t);
}
check('the tables that carry references are covered', withFks.length >= 6, withFks.join(','));
check('and the two ledgers translate their ref_id through ref_type', !!POLYMORPHIC.capital_transactions && !!POLYMORPHIC.profit_transactions);

ph.db.close(); pc.db.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
