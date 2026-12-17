// Run: npx tsx tests/sync_rules2_smoke.ts (from the repo root)
//
// The owner's five sync rules on trial data: different-field edits both apply; same-field from the same base is
// first-accepted-wins on BOTH devices with the loser in the review log (never device clock, no question);
// sequential edits apply normally; delete beats a concurrent edit and an old copy never resurrects; two identical
// movements both land and the same movement re-delivered lands once; a movement before its repair waits and
// auto-applies; a cut after save before ack never double-applies; a quantity change does not block a price
// correction; ledger rewrites are refused to the review log.
import { makeWorld, claim, pairAndBootstrap, count, checker } from './protocol_harness';
import { applyDocuments, firestoreExchange } from '../backend/src/core/sync/firestore';
import { reviewCount } from '../backend/src/core/sync/merge';
import { shopDigest } from '../backend/src/core/sync/canonical';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('محمد','0111')");
await pc.db.run(`INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at)
                 VALUES (1,'DV-0001',1,1,'X','بطارية',75000,75000,'in_repair','2026-12-14T09:00:00.000Z')`);
await pc.db.run("INSERT INTO items (name, name_norm, category_id, sell_price, purchase_price, quantity) VALUES ('شاشة','شاشة',1,90000,60000,0)");
await pc.db.run("INSERT INTO stock_movements (item_id, change_qty, reason, price_at_time) VALUES (1, 5, 'opening_balance', 60000)");
await pc.db.run("UPDATE change_log SET sent_at = '2026-12-01T00:00:00.000Z' WHERE sent_at IS NULL");
await pairAndBootstrap(pc, phone);
const both = async (): Promise<void> => {
  await firestoreExchange(pc.db, pc.ctx);
  await firestoreExchange(phone.db, phone.ctx);
  await firestoreExchange(pc.db, pc.ctx);
  await firestoreExchange(phone.db, phone.ctx);
};
const cust = async (db: typeof pc.db): Promise<{ name: string; phone: string; deleted_at: string | null }> =>
  (await db.get("SELECT name, phone, deleted_at FROM customers WHERE id = 1")) as never;

// ---- different fields both apply ----
await pc.db.run("UPDATE customers SET name = 'محمد مصطفى' WHERE id = 1");
await phone.db.run("UPDATE customers SET phone = '0122' WHERE id = 1");
await both();
check('different-field edits both apply on both devices',
  (await cust(pc.db)).name === 'محمد مصطفى' && (await cust(pc.db)).phone === '0122'
  && (await cust(phone.db)).name === 'محمد مصطفى' && (await cust(phone.db)).phone === '0122');
check('no review entries for different-field edits',
  (await reviewCount(pc.db)) === 0 && (await reviewCount(phone.db)) === 0);

// ---- same field, computer accepted first ----
await pc.db.run("UPDATE customers SET name = 'اسم الكومبيوتر' WHERE id = 1");
await phone.db.run("UPDATE customers SET name = 'اسم الموبايل' WHERE id = 1");
await firestoreExchange(pc.db, pc.ctx);       // computer's edit accepted first
await firestoreExchange(phone.db, phone.ctx); // phone publishes its edit, then applies the computer's
await firestoreExchange(pc.db, pc.ctx);       // computer applies the phone's later edit
check('same-field: first accepted wins on both devices',
  (await cust(pc.db)).name === 'اسم الكومبيوتر' && (await cust(phone.db)).name === 'اسم الكومبيوتر');
check('same-field: the losing value is in the review log, not lost',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM sync_review WHERE reason = 'same-field' AND lost_value LIKE '%اسم الموبايل%'")) >= 1
  || (await count(pc.db, "SELECT COUNT(*) AS n FROM sync_review WHERE reason = 'same-field' AND lost_value LIKE '%اسم الموبايل%'")) >= 1);

// ---- sequential edit after seeing the winner applies normally ----
const reviewBefore = (await reviewCount(pc.db)) + (await reviewCount(phone.db));
await phone.db.run("UPDATE customers SET name = 'اسم بعد ما شاف' WHERE id = 1");
await both();
check('sequential edit applies on both devices',
  (await cust(pc.db)).name === 'اسم بعد ما شاف' && (await cust(phone.db)).name === 'اسم بعد ما شاف');
check('sequential edit is not a conflict', (await reviewCount(pc.db)) + (await reviewCount(phone.db)) === reviewBefore);

// ---- same field, phone accepted first ----
await phone.db.run("UPDATE customers SET phone = '0133' WHERE id = 1");
await pc.db.run("UPDATE customers SET phone = '0144' WHERE id = 1");
await firestoreExchange(phone.db, phone.ctx); // phone accepted first
await firestoreExchange(pc.db, pc.ctx);
await firestoreExchange(phone.db, phone.ctx);
check('same-field: phone-first also wins on both devices',
  (await cust(pc.db)).phone === '0133' && (await cust(phone.db)).phone === '0133');

// ---- delete vs concurrent edit: stays deleted, edit in review log, old copy never resurrects ----
await pc.db.run("UPDATE customers SET deleted_at = '2026-12-17T10:00:00.000Z' WHERE id = 1");
await phone.db.run("UPDATE customers SET name = 'تعديل متزامن' WHERE id = 1");
await both();
check('delete vs edit: record stays deleted on both devices',
  (await cust(pc.db)).deleted_at !== null && (await cust(phone.db)).deleted_at !== null);
check('delete vs edit: the edit is in the review log',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM sync_review WHERE reason IN ('delete-vs-edit','edit-vs-delete')")) >= 1
  || (await count(pc.db, "SELECT COUNT(*) AS n FROM sync_review WHERE reason IN ('delete-vs-edit','edit-vs-delete')")) >= 1);
await phone.db.run("UPDATE sync_cursor SET seq = 0 WHERE peer = 'pc'");
await firestoreExchange(phone.db, phone.ctx);
check('old copy re-delivery does not resurrect', (await cust(phone.db)).deleted_at !== null);

// ---- deliberate restore after seeing the tombstone ----
await phone.db.run('UPDATE customers SET deleted_at = NULL WHERE id = 1');
await both();
check('restore after seeing the delete applies on both devices',
  (await cust(pc.db)).deleted_at === null && (await cust(phone.db)).deleted_at === null);

// ---- two identical movements both land; same movement re-delivered lands once ----
const at = '2026-12-17T11:00:00.000Z';
await pc.db.run("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (5000,'repair_collection','repair',1,?)", at);
await phone.db.run("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (5000,'repair_collection','repair',1,?)", at);
await both();
check('two identical-amount movements both land on both devices',
  (await count(pc.db, 'SELECT COUNT(*) AS n FROM capital_transactions WHERE amount = 5000')) === 2
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM capital_transactions WHERE amount = 5000')) === 2);
await pc.db.run("UPDATE sync_cursor SET seq = 0 WHERE peer = 'android'");
await firestoreExchange(pc.db, pc.ctx);
check('same movement re-delivered lands once',
  (await count(pc.db, 'SELECT COUNT(*) AS n FROM capital_transactions WHERE amount = 5000')) === 2);

// ---- net cut after save before ack: apply, no ack, re-deliver ----
await pc.db.run("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1, 7000, '2026-12-17T12:00:00.000Z')");
await firestoreExchange(pc.db, pc.ctx);   // published
const docs = await phone.client.changes('pc', (await phone.db.get<{ instance: string }>("SELECT instance FROM sync_cursor WHERE peer = 'pc'"))!.instance,
  (await phone.db.get<{ seq: number }>("SELECT seq FROM sync_cursor WHERE peer = 'pc'"))!.seq);
check('payment document is in the queue', docs.length >= 1);
await applyDocuments(phone.db, 'pc', docs);            // saved here; ack never written (the cut)
const paymentsAfterSave = await count(phone.db, 'SELECT COUNT(*) AS n FROM repair_payments WHERE amount = 7000');
await applyDocuments(phone.db, 'pc', docs);            // re-delivery after the cut
check('cut after save before ack: re-delivery does not double-apply',
  paymentsAfterSave === 1 && (await count(phone.db, 'SELECT COUNT(*) AS n FROM repair_payments WHERE amount = 7000')) === 1);

// ---- waiting reference: movement before its repair waits, then auto-applies ----
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('عميل جديد','0155')");
const newCust = (await pc.db.get<{ id: number }>("SELECT id FROM customers WHERE phone = '0155'"))!.id;
await pc.db.run(`INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at)
                 VALUES (2,'DV-0002',2,?,'Y','شاشة',1000,1000,'in_repair','2026-12-17T12:30:00.000Z')`, newCust);
const newRepair = (await pc.db.get<{ id: number }>('SELECT id FROM repairs WHERE repair_number = 2'))!.id;
await pc.db.run("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (?, 9000, '2026-12-17T12:31:00.000Z')", newRepair);
await firestoreExchange(pc.db, pc.ctx);
const pcInstance = (await phone.db.get<{ instance: string }>("SELECT instance FROM sync_cursor WHERE peer = 'pc'"))!.instance;
const cursor = (await phone.db.get<{ seq: number }>("SELECT seq FROM sync_cursor WHERE peer = 'pc'"))!.seq;
const queued = await phone.client.changes('pc', pcInstance, cursor);
const paymentDoc = queued.find((d) => d.tbl === 'repair_payments');
const rest = queued.filter((d) => d !== paymentDoc);
check('waiting test documents queued', !!paymentDoc && rest.length >= 2, `queued=${queued.length}`);
// deliver the payment FIRST, stripped of its parents, as a cut/reordered queue would
await applyDocuments(phone.db, 'pc', [{ ...paymentDoc!, parents: '[]' }]);
check('movement before its repair waits instead of failing',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM sync_waiting')) >= 1
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM repair_payments WHERE amount = 9000')) === 0);
await applyDocuments(phone.db, 'pc', rest);
check('waiting movement auto-applies when the repair arrives',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM repair_payments WHERE amount = 9000')) === 1
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM sync_waiting')) === 0);

// ---- part quantity does not block a purchase-price correction ----
await phone.db.run("INSERT INTO stock_movements (item_id, change_qty, reason, ref_type, ref_id) VALUES (1, -1, 'repair_usage', 'repair', 1)");
await pc.db.run('UPDATE items SET purchase_price = 55000 WHERE id = 1');
const reviewBeforePrice = (await reviewCount(pc.db)) + (await reviewCount(phone.db));
await both();
check('purchase-price correction lands despite the quantity change',
  (await phone.db.get<{ purchase_price: number }>('SELECT purchase_price FROM items WHERE id = 1'))?.purchase_price === 55000
  && (await pc.db.get<{ purchase_price: number }>('SELECT purchase_price FROM items WHERE id = 1'))?.purchase_price === 55000);
check('quantity settled on both devices',
  (await phone.db.get<{ quantity: number }>('SELECT quantity FROM items WHERE id = 1'))?.quantity === 4
  && (await pc.db.get<{ quantity: number }>('SELECT quantity FROM items WHERE id = 1'))?.quantity === 4);
check('no conflict was filed for the price correction',
  (await reviewCount(pc.db)) + (await reviewCount(phone.db)) === reviewBeforePrice);

// ---- ledger rewrite attempt is refused to the review log ----
const ledgerRow = await pc.db.get<{ id: number }>('SELECT id FROM capital_transactions WHERE amount = 5000 LIMIT 1');
const ledgerUid = (await pc.db.get<{ uid: string }>('SELECT uid FROM sync_uid WHERE tbl = ? AND local_id = ?', 'capital_transactions', ledgerRow!.id))!.uid;
const fullRow = await pc.db.get<Record<string, unknown>>('SELECT * FROM capital_transactions WHERE id = ?', ledgerRow!.id);
await applyDocuments(phone.db, 'pc', [{
  id: 'pc_forged_000000000001', protocol: 2, generation: 2, authorUid: pc.uid, instance: pcInstance, seq: 999999,
  device: 'pc', tbl: 'capital_transactions', rowId: ledgerRow!.id, op: 'update', at: new Date().toISOString(),
  row: JSON.stringify({ ...fullRow, amount: 999999 }), uid: ledgerUid, agreed: false, parents: '[]',
  base: JSON.stringify({ fields: { amount: 5000 }, deleted: false }), changed: JSON.stringify(['amount']),
  tombstone: false, acceptedAt: new Date().toISOString(),
}]);
check('ledger rewrite never applies and is logged',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM capital_transactions WHERE amount = 999999')) === 0
  && (await count(phone.db, "SELECT COUNT(*) AS n FROM sync_review WHERE reason = 'ledger-rewrite'")) >= 1);

await both();
check('devices match record by record at the end', (await shopDigest(pc.db)) === (await shopDigest(phone.db)));

await fake.close();
done();
