// Run: npx tsx tests/sync_paid_amount_smoke.ts — paid_amount is the local trigger's business, never the sender's number.
// supplier_purchases.paid_amount is a cached sum the allocation trigger maintains. The merge wrote the sender's value and then
// the trigger added the same allocations again, so the number doubled and the CHECK (paid_amount <= total_cost) refused the
// allocation rows — the phone ended up with the right-looking number and no allocations at all.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { createFirestoreClient } from '../backend/src/core/sync/firestoreClient';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { fakeFirestore } from './firestore_fake';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'paid-'));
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

pc.db.prepare("INSERT INTO suppliers (name, phone) VALUES ('مورد الشاشات','01000000000')").run();
pc.db.prepare("INSERT INTO supplier_purchases (supplier_id, item_name, quantity, unit_cost, total_cost, purchased_at) VALUES (1,'شاشات',2,5000,10000,'2026-12-01T10:00:00.000Z')").run();
pc.db.prepare("INSERT INTO supplier_payments (supplier_id, amount, paid_at) VALUES (1,10000,'2026-12-02T10:00:00.000Z')").run();
const pcPurchase = (pc.db.prepare('SELECT id FROM supplier_purchases ORDER BY id DESC LIMIT 1').get() as { id: number }).id;
const pcPayment = (pc.db.prepare('SELECT id FROM supplier_payments ORDER BY id DESC LIMIT 1').get() as { id: number }).id;
pc.db.prepare('INSERT INTO supplier_payment_allocations (payment_id, purchase_id, amount) VALUES (?,?,3000)').run(pcPayment, pcPurchase);
// the same invoice allocated twice on one device is impossible (unique pair), so the second part of the money goes in as a
// second payment allocated to the same purchase — the sum is what the purchase's paid_amount must show
pc.db.prepare("INSERT INTO supplier_payments (supplier_id, amount, paid_at) VALUES (1,7000,'2026-12-03T10:00:00.000Z')").run();
const pcPayment2 = (pc.db.prepare('SELECT id FROM supplier_payments ORDER BY id DESC LIMIT 1').get() as { id: number }).id;
pc.db.prepare('INSERT INTO supplier_payment_allocations (payment_id, purchase_id, amount) VALUES (?,?,7000)').run(pcPayment2, pcPurchase);
const pcPaid = (pc.db.prepare('SELECT paid_amount AS p FROM supplier_purchases WHERE id = ?').get(pcPurchase) as { p: number }).p;
const pcSum = (pc.db.prepare('SELECT COALESCE(SUM(amount),0) AS s FROM supplier_payment_allocations WHERE purchase_id = ?').get(pcPurchase) as { s: number }).s;
check('the computer agrees with itself before anything travels', pcPaid === pcSum && pcPaid === 10000, `paid=${pcPaid} sum=${pcSum}`);

await both();
await both();
const phPurchase = (ph.db.prepare("SELECT id, paid_amount AS p FROM supplier_purchases ORDER BY id DESC LIMIT 1").get() as { id: number; p: number });
const phSum = (ph.db.prepare('SELECT COALESCE(SUM(amount),0) AS s FROM supplier_payment_allocations WHERE purchase_id = ?').get(phPurchase.id) as { s: number }).s;
check('the phone has both allocations, not just the number', phSum === 10000, `sum=${phSum}`);
check('and its paid_amount is the sum of them, not the sum twice', phPurchase.p === phSum, `paid=${phPurchase.p} sum=${phSum}`);
check('and it equals what the computer shows', phPurchase.p === pcPaid, `phone=${phPurchase.p} computer=${pcPaid}`);

// and it stays right when the purchase is touched again from the other side
pc.db.prepare("UPDATE supplier_purchases SET note = 'وصلت' WHERE id = ?").run(pcPurchase);
await both();
const again = (ph.db.prepare('SELECT paid_amount AS p FROM supplier_purchases ORDER BY id DESC LIMIT 1').get() as { p: number }).p;
check('a later change to the purchase does not move the paid amount', again === pcPaid, `phone=${again} computer=${pcPaid}`);

await fake.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
