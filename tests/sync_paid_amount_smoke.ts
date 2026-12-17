// Run: npx tsx tests/sync_paid_amount_smoke.ts — paid_amount is the local trigger's business, never the sender's.
// supplier_purchases.paid_amount is a cached sum the allocation trigger maintains. Writing the sender's value
// and then letting the trigger add the allocations again doubled it and the CHECK refused the allocation rows.
// Proven over protocol 2 (bootstrap + later changes): allocations land, paid_amount is their sum exactly once.
import { makeWorld, claim, pairAndBootstrap, checker } from './protocol_harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO suppliers (name, phone) VALUES ('مورد الشاشات','01000000000')");
await pc.db.run("INSERT INTO supplier_purchases (supplier_id, item_name, quantity, unit_cost, total_cost, purchased_at) VALUES (1,'شاشات',2,5000,10000,'2026-12-01T10:00:00.000Z')");
await pc.db.run("INSERT INTO supplier_payments (supplier_id, amount, paid_at) VALUES (1,10000,'2026-12-02T10:00:00.000Z')");
const pcPurchase = (await pc.db.get<{ id: number }>('SELECT id FROM supplier_purchases ORDER BY id DESC LIMIT 1'))!.id;
const pcPayment = (await pc.db.get<{ id: number }>('SELECT id FROM supplier_payments ORDER BY id DESC LIMIT 1'))!.id;
await pc.db.run('INSERT INTO supplier_payment_allocations (payment_id, purchase_id, amount) VALUES (?,?,3000)', pcPayment, pcPurchase);
await pc.db.run("INSERT INTO supplier_payments (supplier_id, amount, paid_at) VALUES (1,7000,'2026-12-03T10:00:00.000Z')");
const pcPayment2 = (await pc.db.get<{ id: number }>('SELECT id FROM supplier_payments ORDER BY id DESC LIMIT 1'))!.id;
await pc.db.run('INSERT INTO supplier_payment_allocations (payment_id, purchase_id, amount) VALUES (?,?,7000)', pcPayment2, pcPurchase);
const pcPaid = (await pc.db.get<{ p: number }>('SELECT paid_amount AS p FROM supplier_purchases WHERE id = ?', pcPurchase))!.p;
check('the computer agrees with itself before anything travels', pcPaid === 10000, `paid=${pcPaid}`);

await pairAndBootstrap(pc, phone);
const phPurchase = (await phone.db.get<{ id: number; p: number }>('SELECT id, paid_amount AS p FROM supplier_purchases ORDER BY id DESC LIMIT 1'))!;
const phSum = (await phone.db.get<{ s: number }>(
  'SELECT COALESCE(SUM(amount),0) AS s FROM supplier_payment_allocations WHERE purchase_id = ?', phPurchase.id))!.s;
check('the phone has both allocations, not just the number', phSum === 10000, `sum=${phSum}`);
check('and its paid_amount is the sum of them, not the sum twice', phPurchase.p === phSum, `paid=${phPurchase.p} sum=${phSum}`);
check('and it equals what the computer shows', phPurchase.p === pcPaid, `phone=${phPurchase.p} computer=${pcPaid}`);

// part-quantity movement must not block a purchase-price correction (derived columns are not content)
await pc.db.run("INSERT INTO items (name, name_norm, category_id, sell_price, purchase_price, quantity) VALUES ('شاشة','شاشة',1,90000,60000,0)");
await firestoreExchange(pc.db, pc.ctx);
await firestoreExchange(phone.db, phone.ctx);
const phItem = (await phone.db.get<{ id: number }>("SELECT id FROM items WHERE name = 'شاشة'"))!.id;
await phone.db.run("INSERT INTO stock_movements (item_id, change_qty, reason, price_at_time) VALUES (?, 3, 'opening_balance', 60000)", phItem);
await pc.db.run("UPDATE items SET purchase_price = 55000 WHERE name = 'شاشة'");
await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(pc.db, pc.ctx);
await firestoreExchange(phone.db, phone.ctx);
const item = await phone.db.get<{ purchase_price: number; quantity: number }>("SELECT purchase_price, quantity FROM items WHERE name = 'شاشة'");
check('a quantity movement does not block the price correction',
  item?.purchase_price === 55000 && item?.quantity === 3, JSON.stringify(item));

// and paid_amount stays right when the purchase is touched again from the other side
await pc.db.run("UPDATE supplier_purchases SET note = 'وصلت' WHERE id = ?", pcPurchase);
await firestoreExchange(pc.db, pc.ctx);
await firestoreExchange(phone.db, phone.ctx);
const again = (await phone.db.get<{ p: number }>('SELECT paid_amount AS p FROM supplier_purchases ORDER BY id DESC LIMIT 1'))!.p;
check('a later change to the purchase does not move the paid amount', again === pcPaid, `phone=${again} computer=${pcPaid}`);

await fake.close();
done();
