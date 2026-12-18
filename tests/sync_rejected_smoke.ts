// Run: npx tsx tests/sync_rejected_smoke.ts — a row the database refuses is a named problem, not a stuck queue.
// One refused row must not stop the cursor: it is filed with the reason in his words (which row, which device,
// why), the values are kept, the apply moves on, and answering it applies it. Triggers: a duplicate
// items.internal_code, a device model that normalises onto an existing one («A12» / «A 12»), an allocation for a
// payment+purchase pair this device already has, and the same stock sold on both devices before either sale
// travelled (first applied wins; the second movement is RETURNED as a report, not a question). An item that
// arrives carrying a movement is forced on without its code, because the parts physically sit in one place.
import { makeWorld, claim, pairAndBootstrap, count, checker } from './protocol_harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { applyMergeBundle, type MergeBundle } from '../backend/src/core/sync/merge';
import { openConflicts, openReports, resolveConflict } from '../backend/src/core/sync/conflicts';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
// the computer's shop first; the phone receives it by bootstrap, then creates the colliding rows
await pc.db.run("INSERT INTO items (name, name_norm, category_id, internal_code, sell_price) VALUES ('صنف الكومبيوتر','صنف الكومبيوتر',1,'IC-1',10000)");
await pc.db.run("INSERT INTO device_models (name, name_norm, brand) VALUES ('A12','a12','Samsung')");
await pc.db.run("INSERT INTO items (name, name_norm, category_id, sell_price) VALUES ('شاشة','شاشة',1,30000)");
await pc.db.run("INSERT INTO stock_movements (item_id, change_qty, reason) VALUES ((SELECT id FROM items WHERE name = 'شاشة'),5,'opening_balance')");
await pc.db.run("INSERT INTO items (name, name_norm, category_id, internal_code, sell_price) VALUES ('صنف بكود','صنف بكود',1,'IC-2',5000)");
await pc.db.run("INSERT INTO items (name, name_norm, category_id, sell_price) VALUES ('بطارية','بطارية',1,15000)");
await pc.db.run("INSERT INTO stock_movements (item_id, change_qty, reason) VALUES ((SELECT id FROM items WHERE name = 'بطارية'),10,'opening_balance')");
await pairAndBootstrap(pc, phone);
const qty = async (db: typeof pc.db, name: string): Promise<number> =>
  (await db.get<{ q: number }>('SELECT quantity AS q FROM items WHERE name = ?', name))?.q ?? -1;
const has = async (db: typeof pc.db, sql: string, ...a: unknown[]): Promise<boolean> =>
  ((await db.get<{ n: number }>(sql, ...a))?.n ?? 0) > 0;

// 1+2. duplicate internal_code and a model that normalises onto an existing one, entered on the phone.
// (The bootstrap copies are renamed locally with the journal paused, simulating rows the phone entered
// independently before pairing — the collision the computer must refuse is the arriving row's code/name.)
await phone.db.run('UPDATE sync_state SET applying = 1');
await phone.db.run("UPDATE items SET internal_code = NULL WHERE internal_code IN ('IC-1','IC-2')");
await phone.db.run("UPDATE device_models SET name = 'A12-محلي', name_norm = 'a12-محلي' WHERE name = 'A12'");
await phone.db.run('UPDATE sync_state SET applying = 0');
await phone.db.run("INSERT INTO items (name, name_norm, category_id, internal_code, sell_price) VALUES ('صنف الموبايل','صنف الموبايل',(SELECT category_id FROM items WHERE name = 'صنف الكومبيوتر'),'IC-1',20000)");
await phone.db.run("INSERT INTO device_models (name, name_norm, brand) VALUES ('A 12','a12','Samsung')");
// 4. the same stock sold on both devices before either sale travelled
const pcScreen = (await pc.db.get<{ id: number }>("SELECT id FROM items WHERE name = 'شاشة'"))!.id;
const phScreen = (await phone.db.get<{ id: number }>("SELECT id FROM items WHERE name = 'شاشة'"))!.id;
await phone.db.run("INSERT INTO stock_movements (item_id, change_qty, reason) VALUES (?,-4,'adjustment')", phScreen);
await pc.db.run("INSERT INTO stock_movements (item_id, change_qty, reason) VALUES (?,-2,'adjustment')", pcScreen);
// 5. an item the computer would refuse (same unique code) arriving carrying a movement: forced on, code dropped
await phone.db.run("INSERT INTO items (name, name_norm, category_id, internal_code, sell_price) VALUES ('صنف مع حركة','صنف مع حركة',(SELECT category_id FROM items WHERE name = 'صنف بكود'),'IC-2',7000)");
await phone.db.run("INSERT INTO stock_movements (item_id, change_qty, reason) VALUES ((SELECT id FROM items WHERE name = 'صنف مع حركة'),7,'opening_balance')");
// 6. a count against a book that then moves on the computer
const phBattery = (await phone.db.get<{ id: number }>("SELECT id FROM items WHERE name = 'بطارية'"))!.id;
await phone.db.run("INSERT INTO stock_movements (item_id, change_qty, reason, counted_qty, book_qty) VALUES (?,2,'adjustment',12,10)", phBattery);
await pc.db.run("INSERT INTO stock_movements (item_id, change_qty, reason) VALUES ((SELECT id FROM items WHERE name = 'بطارية'),5,'purchase_receipt')");
// an ordinary row after all of them: if the queue stops at a refusal, this never arrives
await phone.db.run("INSERT INTO categories (name) VALUES ('قسم بعد المشاكل')");
await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(pc.db, pc.ctx);

check('the row after the refused ones still arrives: the queue moved past them',
  await has(pc.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'قسم بعد المشاكل'"));
check('and none of the refused rows landed behind his back',
  !(await has(pc.db, "SELECT COUNT(*) AS n FROM items WHERE name = 'صنف الموبايل'"))
  && !(await has(pc.db, "SELECT COUNT(*) AS n FROM device_models WHERE name = 'A 12'"))
  && (await qty(pc.db, 'شاشة')) === 3, `quantity=${await qty(pc.db, 'شاشة')}`);

// 3. an allocation for a payment+purchase pair this device already has: the pair is unique, the identity is not
await pc.db.run("INSERT INTO suppliers (name, phone) VALUES ('مورد الشاشات','01000000000')");
const pcSupplier = (await pc.db.get<{ id: number }>('SELECT id FROM suppliers ORDER BY id DESC LIMIT 1'))!.id;
await pc.db.run("INSERT INTO supplier_purchases (supplier_id, item_name, quantity, unit_cost, total_cost, purchased_at) VALUES (?,'شاشات',2,5000,10000,'2026-12-01T10:00:00.000Z')", pcSupplier);
const pcPurchase = (await pc.db.get<{ id: number }>('SELECT id FROM supplier_purchases ORDER BY id DESC LIMIT 1'))!.id;
await pc.db.run("INSERT INTO supplier_payments (supplier_id, amount, paid_at) VALUES (?,10000,'2026-12-02T10:00:00.000Z')", pcSupplier);
const pcPayment = (await pc.db.get<{ id: number }>('SELECT id FROM supplier_payments ORDER BY id DESC LIMIT 1'))!.id;
await pc.db.run('INSERT INTO supplier_payment_allocations (payment_id, purchase_id, amount) VALUES (?,?,3000)', pcPayment, pcPurchase);
await pc.db.run("INSERT INTO id_map (tbl, remote_id, local_id) VALUES ('supplier_payments', 550, ?)", pcPayment);
await pc.db.run("INSERT INTO id_map (tbl, remote_id, local_id) VALUES ('supplier_purchases', 551, ?)", pcPurchase);
const mixed = await applyMergeBundle(pc.db, {
  from: 'android',
  rows: {
    supplier_payment_allocations: [{ id: 552, payment_id: 550, purchase_id: 551, amount: 5000, __uid: 'uid-alloc-552' }],
    categories: [{ id: 553, name: 'قسم مع التوزيع', __uid: 'uid-cat-553' }],
  },
} as MergeBundle);
check('a refused row inside a bundle does not stop the row after it',
  await has(pc.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'قسم مع التوزيع'"));
check('and the refused row is counted as refused, not as applied',
  (mixed.rejected?.length ?? 0) === 1 && !(await has(pc.db, 'SELECT COUNT(*) AS n FROM supplier_payment_allocations WHERE amount = 5000')));

const open_ = await openConflicts(pc.db);
const rejected = open_.filter((c) => c.reason === 'rejected');
const detailOf = (tbl: string): string => rejected.find((c) => c.tbl === tbl)?.detail ?? '';
check('three are filed as named problems he can answer, none silent', rejected.length === 3,
  JSON.stringify(open_.map((c) => [c.tbl, c.reason])));
check('the duplicate code is said in his words',
  /صنف/.test(detailOf('items')) && /صنف الموبايل/.test(detailOf('items')) && /بالكود نفسه/.test(detailOf('items')),
  detailOf('items'));
check('the model that normalises onto another is said in his words',
  /موديل/.test(detailOf('device_models')) && /بالاسم نفسه/.test(detailOf('device_models')), detailOf('device_models'));
check('the allocation for a pair he already has is said in his words',
  /توزيع دفعة/.test(detailOf('supplier_payment_allocations')) && /موزعة/.test(detailOf('supplier_payment_allocations')),
  detailOf('supplier_payment_allocations'));
check('a count that arrived after the book moved did not overwrite it', (await qty(pc.db, 'بطارية')) === 15,
  `computer=${await qty(pc.db, 'بطارية')}`);
const reports = await openReports(pc.db);
const countReport = reports.find((r) => /جرد/.test(r.detail))?.detail ?? '';
check('and it is reported with the numbers: counted, the book when he counted, the book now',
  /جرد/.test(countReport) && /بطارية/.test(countReport) && /العدد 12/.test(countReport) && /كان الرصيد 10/.test(countReport) && /الآن 15/.test(countReport),
  countReport);
const movementReport = reports.find((r) => /حركة مخزون/.test(r.detail))?.detail ?? '';
check('the movement that lost is a report, not a question',
  rejected.every((c) => c.tbl !== 'stock_movements') && !!movementReport, movementReport);
check('the report names the movement, the quantity and the balance',
  /حركة مخزون -4/.test(movementReport) && /شاشة/.test(movementReport) && /الرصيد هنا 3/.test(movementReport),
  movementReport);
check('and the balance it could not change is exactly as the first sale left it', (await qty(pc.db, 'شاشة')) === 3);
check('the item that came with a movement was forced onto this device, without its code',
  (await has(pc.db, "SELECT COUNT(*) AS n FROM items WHERE name = 'صنف مع حركة' AND internal_code IS NULL"))
  && (await qty(pc.db, 'صنف مع حركة')) === 7, `quantity=${await qty(pc.db, 'صنف مع حركة')}`);

// answering one applies it: he frees the code on the computer, then takes the phone's row
await pc.db.run("UPDATE items SET internal_code = NULL WHERE name = 'صنف الكومبيوتر'");
const itemConflict = rejected.find((c) => c.tbl === 'items')!;
await resolveConflict(pc.db, itemConflict.id, 'remote');
check('answering the problem applies the row that was refused',
  await has(pc.db, "SELECT COUNT(*) AS n FROM items WHERE name = 'صنف الموبايل'"));
check('and the problem is closed, not left open', (await openConflicts(pc.db)).every((c) => c.id !== itemConflict.id));

// a returned movement stays returned through later exchanges
await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(pc.db, pc.ctx);
await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(pc.db, pc.ctx);
check('a returned movement stays returned', (await qty(pc.db, 'شاشة')) === 3, `computer=${await qty(pc.db, 'شاشة')}`);
const left = await openConflicts(pc.db);
check('and no question about the movement or the forced item is left',
  left.every((c) => c.tbl !== 'stock_movements' && !(c.tbl === 'items' && c.reason === 'changed-here')),
  JSON.stringify(left.map((c) => [c.tbl, c.reason])));

await fake.close();
done();
