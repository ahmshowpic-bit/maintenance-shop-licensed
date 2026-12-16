// Run: npx tsx tests/sync_rejected_smoke.ts — a row the database refuses is a named problem, not a stuck queue.
// The review's L5: one row that cannot be applied threw out of the apply, so the cursor never moved and everything after it
// from that device waited. Now the row is caught, filed with the reason in his words (which row, which device, why), and the
// apply moves on. It is never a silent drop: the values are kept, and answering it applies it.
// The four triggers the review named: a duplicate items.internal_code, a device model that normalises onto an existing one
// («A12» / «A 12»), an allocation for a payment+purchase pair this device already has, and the same stock sold on both
// devices before either sale travelled. That last one follows his rule, in his words: the parts physically sit in one place,
// the device that applied the change FIRST wins, and the second movement is RETURNED — a report he reads, not a question he
// answers. And if the item does not exist on the other device, it is forced onto it with the movement, not refused.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { createFirestoreClient } from '../backend/src/core/sync/firestoreClient';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { applyMergeBundle, type MergeBundle } from '../backend/src/core/sync/merge';
import { openConflicts, openReports, resolveConflict } from '../backend/src/core/sync/conflicts';
import { fakeFirestore } from './firestore_fake';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rej-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const open = (n: string) => { const o = openDatabase({ path: path.join(tmp, n), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return { db: o.db, adb: new NodeADb(o.db) }; };
const ph = open('ph.db'); const pc = open('pc.db');
const fake = await fakeFirestore();
const target = { projectId: 'demo', apiKey: 'k', baseUrl: fake.url };
const phClient = createFirestoreClient(target); const pcClient = createFirestoreClient(target);
await phClient.useToken('owner', 'emulator-shop'); await pcClient.useToken('owner', 'emulator-shop');
const phone = () => firestoreExchange(ph.adb, phClient, 'phone');
const computer = () => firestoreExchange(pc.adb, pcClient, 'pc');
const both = async () => { await phone(); await computer(); await phone(); };
const qty = (d: typeof ph.db, name: string): number =>
  (d.prepare('SELECT quantity AS q FROM items WHERE name = ?').get(name) as { q: number } | undefined)?.q ?? -1;
const has = (d: typeof ph.db, sql: string, ...a: unknown[]): boolean => (d.prepare(sql).get(...(a as never[])) as { n: number }).n > 0;

// 1. a duplicate internal_code: the same code on a different item, entered on the phone
pc.db.prepare("INSERT INTO items (name, name_norm, category_id, internal_code, sell_price) VALUES ('صنف الكومبيوتر','صنف الكومبيوتر',1,'IC-1',10000)").run();
ph.db.prepare("INSERT INTO items (name, name_norm, category_id, internal_code, sell_price) VALUES ('صنف الموبايل','صنف الموبايل',1,'IC-1',20000)").run();

// 2. a device model that normalises onto one the computer already has: «A12» there, «A 12» here
pc.db.prepare("INSERT INTO device_models (name, name_norm, brand) VALUES ('A12','a12','Samsung')").run();
ph.db.prepare("INSERT INTO device_models (name, name_norm, brand) VALUES ('A 12','a12','Samsung')").run();

// 4. a stock balance that would go negative: the same stock sold on both devices before either sale travelled
pc.db.prepare("INSERT INTO items (name, name_norm, category_id, sell_price) VALUES ('شاشة','شاشة',1,30000)").run();
pc.db.prepare("INSERT INTO stock_movements (item_id, change_qty, reason) VALUES ((SELECT id FROM items WHERE name = 'شاشة'),5,'opening_balance')").run();
await both();
const pcScreen = (pc.db.prepare("SELECT id FROM items WHERE name = 'شاشة'").get() as { id: number }).id;
const phScreen = (ph.db.prepare("SELECT id FROM items WHERE name = 'شاشة'").get() as { id: number }).id;
// different quantities, so the ledger's own "same event" recognition does not fold them: two real sales
ph.db.prepare("INSERT INTO stock_movements (item_id, change_qty, reason) VALUES (?,-4,'adjustment')").run(phScreen);
pc.db.prepare("INSERT INTO stock_movements (item_id, change_qty, reason) VALUES (?,-2,'adjustment')").run(pcScreen);

// 5. an item the computer would refuse (the same unique code) that arrives carrying a movement: the item is FORCED onto the
// device with the movement, because the parts physically sit in one place and the code is not stock
pc.db.prepare("INSERT INTO items (name, name_norm, category_id, internal_code, sell_price) VALUES ('صنف بكود','صنف بكود',1,'IC-2',5000)").run();
ph.db.prepare("INSERT INTO items (name, name_norm, category_id, internal_code, sell_price) VALUES ('صنف مع حركة','صنف مع حركة',1,'IC-2',7000)").run();
ph.db.prepare("INSERT INTO stock_movements (item_id, change_qty, reason) VALUES ((SELECT id FROM items WHERE name = 'صنف مع حركة'),7,'opening_balance')").run();

// 6. a count is an absolute quantity, so it only means anything against the book it was taken on
pc.db.prepare("INSERT INTO items (name, name_norm, category_id, sell_price) VALUES ('بطارية','بطارية',1,15000)").run();
pc.db.prepare("INSERT INTO stock_movements (item_id, change_qty, reason) VALUES ((SELECT id FROM items WHERE name = 'بطارية'),10,'opening_balance')").run();
await both();
const phBattery = (ph.db.prepare("SELECT id FROM items WHERE name = 'بطارية'").get() as { id: number }).id;
// he counts 12 in the drawer on the phone, where the book says 10
ph.db.prepare("INSERT INTO stock_movements (item_id, change_qty, reason, counted_qty, book_qty) VALUES (?,2,'adjustment',12,10)").run(phBattery);
// meanwhile a purchase of 5 lands on the computer, so its book is no longer the one he counted against
pc.db.prepare("INSERT INTO stock_movements (item_id, change_qty, reason) VALUES ((SELECT id FROM items WHERE name = 'بطارية'),5,'purchase_receipt')").run();

// the phone then writes one ordinary row AFTER all of them: if the queue stops at a refusal, this never arrives
ph.db.prepare("INSERT INTO categories (name) VALUES ('قسم بعد المشاكل')").run();
await phone(); await computer();

check('the row after the refused ones still arrives: the queue moved past them',
  has(pc.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'قسم بعد المشاكل'"));
check('and none of the refused rows landed behind his back',
  !has(pc.db, "SELECT COUNT(*) AS n FROM items WHERE name = 'صنف الموبايل'")
  && !has(pc.db, "SELECT COUNT(*) AS n FROM device_models WHERE name = 'A 12'")
  && qty(pc.db, 'شاشة') === 3, `quantity=${qty(pc.db, 'شاشة')}`);

// 3. an allocation for a payment+purchase pair this device already has: the pair is unique, the identity is not.
// Applied as one bundle with a good row after it, so this also proves the apply itself keeps going past a refusal.
pc.db.prepare("INSERT INTO suppliers (name, phone) VALUES ('مورد الشاشات','01000000000')").run();
const pcSupplier = (pc.db.prepare('SELECT id FROM suppliers ORDER BY id DESC LIMIT 1').get() as { id: number }).id;
pc.db.prepare("INSERT INTO supplier_purchases (supplier_id, item_name, quantity, unit_cost, total_cost, purchased_at) VALUES (?,'شاشات',2,5000,10000,'2026-12-01T10:00:00.000Z')").run(pcSupplier);
const pcPurchase = (pc.db.prepare('SELECT id FROM supplier_purchases ORDER BY id DESC LIMIT 1').get() as { id: number }).id;
pc.db.prepare("INSERT INTO supplier_payments (supplier_id, amount, paid_at) VALUES (?,10000,'2026-12-02T10:00:00.000Z')").run(pcSupplier);
const pcPayment = (pc.db.prepare('SELECT id FROM supplier_payments ORDER BY id DESC LIMIT 1').get() as { id: number }).id;
pc.db.prepare('INSERT INTO supplier_payment_allocations (payment_id, purchase_id, amount) VALUES (?,?,3000)').run(pcPayment, pcPurchase);
// the ids the phone would send, already translated
pc.db.prepare("INSERT INTO id_map (tbl, remote_id, local_id) VALUES ('supplier_payments', 550, ?)").run(pcPayment);
pc.db.prepare("INSERT INTO id_map (tbl, remote_id, local_id) VALUES ('supplier_purchases', 551, ?)").run(pcPurchase);
const mixed = await applyMergeBundle(pc.adb, {
  from: 'phone',
  rows: {
    supplier_payment_allocations: [{ id: 552, payment_id: 550, purchase_id: 551, amount: 5000, __uid: 'uid-alloc-552' }],
    categories: [{ id: 553, name: 'قسم مع التوزيع', __uid: 'uid-cat-553' }],
  },
} as MergeBundle);
check('a refused row inside a bundle does not stop the row after it', has(pc.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'قسم مع التوزيع'"));
check('and the refused row is counted as refused, not as applied', (mixed.rejected?.length ?? 0) === 1 && !has(pc.db, 'SELECT COUNT(*) AS n FROM supplier_payment_allocations WHERE amount = 5000'));

const open_ = await openConflicts(pc.adb);
const rejected = open_.filter((c) => c.reason === 'rejected');
const detailOf = (tbl: string): string => rejected.find((c) => c.tbl === tbl)?.detail ?? '';
check('three are filed as named problems he can answer, none silent', rejected.length === 3, JSON.stringify(open_.map((c) => [c.tbl, c.reason])));
check('the duplicate code is said in his words', /صنف/.test(detailOf('items')) && /صنف الموبايل/.test(detailOf('items')) && /نفس الكود/.test(detailOf('items')) && /الموبايل/.test(detailOf('items')), detailOf('items'));
check('the model that normalises onto another is said in his words', /موديل/.test(detailOf('device_models')) && /نفس الاسم/.test(detailOf('device_models')), detailOf('device_models'));
check('the allocation for a pair he already has is said in his words', /توزيع دفعة/.test(detailOf('supplier_payment_allocations')) && /متوزعة/.test(detailOf('supplier_payment_allocations')), detailOf('supplier_payment_allocations'));
check('a count that arrived after the book moved did not overwrite it', qty(pc.db, 'بطارية') === 15, `computer=${qty(pc.db, 'بطارية')}`);
const reports = await openReports(pc.adb);
const countReport = reports.find((r) => /جرد/.test(r.detail))?.detail ?? '';
check('and it is reported with the numbers: counted, the book when he counted, the book now',
  /جرد/.test(countReport) && /بطارية/.test(countReport) && /عدّيت 12/.test(countReport) && /كان 10/.test(countReport) && /دلوقتي 15/.test(countReport), countReport);
const movementReport = reports.find((r) => /حركة مخزون/.test(r.detail))?.detail ?? '';
check('the movement that lost is a report, not a question', rejected.every((c) => c.tbl !== 'stock_movements') && !!movementReport, movementReport);
check('the report names the movement, the quantity, the device and the balance',
  /حركة مخزون -4/.test(movementReport) && /شاشة/.test(movementReport) && /الموبايل/.test(movementReport) && /الرصيد عندك 3/.test(movementReport), movementReport);
check('and the balance it could not change is exactly as the first sale left it', qty(pc.db, 'شاشة') === 3, `computer=${qty(pc.db, 'شاشة')}`);
check('the item that came with a movement was forced onto this device, without its code',
  has(pc.db, "SELECT COUNT(*) AS n FROM items WHERE name = 'صنف مع حركة' AND internal_code IS NULL")
  && qty(pc.db, 'صنف مع حركة') === 7, `quantity=${qty(pc.db, 'صنف مع حركة')}`);

// answering one applies it: he frees the code on the computer, then takes the phone's row
pc.db.prepare("UPDATE items SET internal_code = NULL WHERE name = 'صنف الكومبيوتر'").run();
const itemConflict = rejected.find((c) => c.tbl === 'items')!;
await resolveConflict(pc.adb, itemConflict.id, 'remote');
check('answering the problem applies the row that was refused', has(pc.db, "SELECT COUNT(*) AS n FROM items WHERE name = 'صنف الموبايل'"));
check('and the problem is closed, not left open', (await openConflicts(pc.adb)).every((c) => c.id !== itemConflict.id));

// the rule is final for a returned movement: a later exchange does not slip it in behind his back
await both(); await both();
check('a returned movement stays returned', qty(pc.db, 'شاشة') === 3, `computer=${qty(pc.db, 'شاشة')}`);
const left = await openConflicts(pc.adb);
check('and the queue is still empty of questions about the movement or the item it came with',
  left.every((c) => c.tbl !== 'stock_movements' && !(c.tbl === 'items' && c.reason === 'changed-here')),
  JSON.stringify(left.map((c) => [c.tbl, c.reason])));

await fake.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
