// Run: npx tsx tests/sync_duplicate_merge_smoke.ts — «ادمجهم»: two copies of one repair become one, and the book keeps one of everything.
// The pair he saw: DV-0009 made on the phone, DV-0173 made on the computer, same customer, same device, same fault, the
// same 200 taken, the phone number typed on one copy only. Merging must move what only the duplicate has, count the
// identical payment once, keep the phone number, and remove the duplicate with its money reversed and its parts back in
// stock — nothing left pointing at a row that is gone, and no cash counted twice.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { buildContainer } from '../backend/src/container';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { syncOnce, memoryStore } from '../backend/src/core/sync/transport';
import { detectDuplicates, openDuplicates } from '../backend/src/core/sync/duplicates';
import { createApp } from '../backend/src/app';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dup-merge-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const open = (name: string) => { const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return o; };

const phDb = open('ph.db'); const pcDb = open('pc.db');
const ph = new NodeADb(phDb.db); const pc = new NodeADb(pcDb.db);
const store = memoryStore();
const phone = () => syncOnce(ph, { device: 'android', peer: 'pc', store });
const computer = () => syncOnce(pc, { device: 'pc', peer: 'android', store });

// the same repair typed on both devices before they ever exchanged
phDb.db.prepare("INSERT INTO customers (name, phone) VALUES ('جوزيف','')").run();
phDb.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at) VALUES (9,'DV-0009',9,1,'x689','شاشة',80000,80000,'ready','2026-10-17T09:00:00.000Z')").run();
phDb.db.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1, 20000, '2026-10-17T09:30:00.000Z')").run();
pcDb.db.prepare("INSERT INTO customers (name, phone) VALUES ('جوزيف','01226442435')").run();
pcDb.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at) VALUES (173,'DV-0173',173,1,'X689','شاشة ',80000,80000,'ready','2026-10-17T08:00:00.000Z')").run();
pcDb.db.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1, 20000, '2026-10-17T09:30:00.000Z')").run();
await phone(); await computer(); await phone();

// the container on the phone's database: the real service, the real ledger
const c = buildContainer({ db: phDb.db, capabilities: phDb.capabilities });
const devices = c.services.devices;

// Two copies typed separately carry two identities, so they are NOT a duplicate. This proof is about the merge
// machinery, so it plants the one thing that makes two rows the same record: a shared identity from the change log.
const firstUid = (phDb.db.prepare("SELECT uid FROM sync_uid WHERE tbl = 'repairs' ORDER BY local_id LIMIT 1").get() as { uid: string }).uid;
phDb.db.prepare("INSERT INTO sync_uid_peer (tbl, uid, local_id) SELECT 'repairs', ?, id FROM repairs ORDER BY id DESC LIMIT 1").run(firstUid);
const found = await detectDuplicates(ph);
check('the pair is found on the phone once the two rows carry one identity', found === 1, `${found} open`);
const pair = (await openDuplicates(ph))[0]!;
const codes = [pair.aLabel, pair.bLabel];
check('both codes are the ones he sees', codes.includes('DV-0009') && codes.includes('DV-0173'), codes.join(' / '));

// a part only the duplicate has, and the same payment on both copies
const catId = Number((phDb.db.prepare('SELECT MIN(id) AS id FROM categories').get() as { id: number }).id);
const itemId = Number(phDb.db.prepare("INSERT INTO items (name, name_norm, category_id, purchase_price, sell_price) VALUES ('شاشة x689','شاشة x689',?,40000,50000)").run(catId).lastInsertRowid);
const survivorId = Number((phDb.db.prepare("SELECT id FROM repairs WHERE device_code = 'DV-0009'").get() as { id: number }).id);
const loserId = Number((phDb.db.prepare("SELECT id FROM repairs WHERE device_code = 'DV-0173'").get() as { id: number }).id);
phDb.db.prepare("INSERT INTO repair_items (repair_id, item_id, item_name, quantity, price_at_time, cost_at_time) VALUES (?, ?, 'شاشة x689', 1, 50000, 40000)").run(loserId, itemId);
// live shape: both copies carry status history (append-only), the same part on both, a part and a payment only the
// duplicate has, and stock movements behind the parts. Re-pointing history rows used to abort the whole merge with
// LEDGER_IMMUTABLE («لا يمكن تعديل السجل المالي أو المخزني أو حذفه»).
const item2Id = Number(phDb.db.prepare("INSERT INTO items (name, name_norm, category_id, purchase_price, sell_price) VALUES ('فلاتة x689','فلاتة x689',?,10000,15000)").run(catId).lastInsertRowid);
phDb.db.prepare("INSERT INTO repair_items (repair_id, item_id, item_name, quantity, price_at_time, cost_at_time) VALUES (?, ?, 'شاشة x689', 1, 50000, 40000)").run(survivorId, itemId);
phDb.db.prepare("INSERT INTO repair_items (repair_id, item_id, item_name, quantity, price_at_time, cost_at_time) VALUES (?, ?, 'فلاتة x689', 1, 15000, 10000)").run(loserId, item2Id);
for (const [item, qty, reason, ref] of [[itemId, 5, 'opening_balance', null], [itemId, -1, 'repair_usage', survivorId], [itemId, -1, 'repair_usage', loserId], [item2Id, 2, 'opening_balance', null], [item2Id, -1, 'repair_usage', loserId]] as const) {
  phDb.db.prepare("INSERT INTO stock_movements (item_id, change_qty, reason, ref_type, ref_id) VALUES (?, ?, ?, ?, ?)").run(item, qty, reason, ref ? 'repair' : null, ref);
}
phDb.db.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (?, 5000, '2026-10-17T12:00:00.000Z')").run(loserId);
phDb.db.prepare("INSERT INTO repair_status_history (repair_id, from_status, to_status, note, changed_at) VALUES (?, NULL, 'in_repair', 'استلام الجهاز', '2026-10-17T09:00:00.000Z')").run(survivorId);
phDb.db.prepare("INSERT INTO repair_status_history (repair_id, from_status, to_status, note, changed_at) VALUES (?, NULL, 'in_repair', 'استلام الجهاز', '2026-10-17T09:00:00.000Z')").run(loserId);
phDb.db.prepare("INSERT INTO repair_status_history (repair_id, from_status, to_status, note, changed_at) VALUES (?, 'in_repair', 'ready', 'جاهز', '2026-10-17T13:00:00.000Z')").run(loserId);
const stockBefore = Number((phDb.db.prepare('SELECT quantity FROM items WHERE id = ?').get(itemId) as { quantity: number }).quantity);

const merged = devices.mergeDuplicate(pair.id);
const r = merged.data;
check('the old copy DV-0009 survives even if duplicate timestamp is earlier', r.survivorCode === 'DV-0009' && r.removedCode === 'DV-0173', `${r.survivorCode} keeps, ${r.removedCode} goes`);
check('the phone number is on the surviving customer', r.copied.includes('phone') && (phDb.db.prepare('SELECT phone FROM customers WHERE id = (SELECT customer_id FROM repairs WHERE id = ?)').get(survivorId) as { phone: string }).phone === '01226442435', JSON.stringify(r.copied));
check('the part only the duplicate had moved, the identical part counted once', r.movedParts === 1 && r.droppedParts === 1 && (phDb.db.prepare('SELECT COUNT(*) AS n FROM repair_items WHERE repair_id = ?').get(survivorId) as { n: number }).n === 2, `moved ${r.movedParts}, dropped ${r.droppedParts}`);
check('the identical payment counted once, the unique payment moved', r.droppedPayments === 1 && r.movedPayments === 1, `dropped ${r.droppedPayments}, moved ${r.movedPayments}`);
check('the survivor has both payments', (phDb.db.prepare('SELECT COUNT(*) AS n FROM repair_payments WHERE repair_id = ? AND deleted_at IS NULL').get(survivorId) as { n: number }).n === 2);
check('unique history appended to survivor, loser history untouched', r.movedHistory === 1 && (phDb.db.prepare('SELECT COUNT(*) AS n FROM repair_status_history WHERE repair_id = ?').get(survivorId) as { n: number }).n === 2 && (phDb.db.prepare('SELECT COUNT(*) AS n FROM repair_status_history WHERE repair_id = ?').get(loserId) as { n: number }).n === 2, `movedHistory ${r.movedHistory}`);
check('the duplicate is gone from the lists', (phDb.db.prepare('SELECT deleted_at FROM repairs WHERE id = ?').get(loserId) as { deleted_at: string | null }).deleted_at !== null);
check('the identical part went back to stock, the unique part stayed consumed', Number((phDb.db.prepare('SELECT quantity FROM items WHERE id = ?').get(itemId) as { quantity: number }).quantity) === stockBefore + 1 && Number((phDb.db.prepare('SELECT quantity FROM items WHERE id = ?').get(item2Id) as { quantity: number }).quantity) === 1, `stock ${stockBefore} -> ${(phDb.db.prepare('SELECT quantity FROM items WHERE id = ?').get(itemId) as { quantity: number }).quantity}`);

// the money: one of everything, and the duplicate's own posting reversed to nothing
const posted = c.services.treasury.postedForRepair(survivorId);
const postedLoser = c.services.treasury.postedForRepair(loserId);
check('the cash he took is in the book once, not once per copy', posted.capital + postedLoser.capital === 25000, `survivor ${posted.capital} + duplicate ${postedLoser.capital}`);
check('and the duplicate carries nothing after the reversal', postedLoser.capital === 0 && postedLoser.profit === 0, JSON.stringify(postedLoser));

await phone(); await computer(); await phone();
check('merge synced to the other device: loser tombstoned there', (pcDb.db.prepare("SELECT deleted_at FROM repairs WHERE device_code = 'DV-0173'").get() as { deleted_at: string | null }).deleted_at !== null);
check('survivor live on the other device with both payments', (pcDb.db.prepare("SELECT COUNT(*) AS n FROM repair_payments p JOIN repairs r ON r.id = p.repair_id WHERE r.device_code = 'DV-0009' AND p.deleted_at IS NULL").get() as { n: number }).n === 2);
await phone(); await computer();
check('re-sync does not duplicate the merge', (pcDb.db.prepare("SELECT COUNT(*) AS n FROM repair_payments p JOIN repairs r ON r.id = p.repair_id WHERE r.device_code = 'DV-0009' AND p.deleted_at IS NULL").get() as { n: number }).n === 2);

check('the pair is answered as merged', (await openDuplicates(ph)).length === 0, `${(await openDuplicates(ph)).length} open`);
const again = await detectDuplicates(ph);
check('detecting again does not reopen it', again === 0, `${again} open`);
let refused = '';
try { devices.mergeDuplicate(pair.id); } catch (e) { refused = (e as { message?: string }).message ?? 'error'; }
check('merging the same pair twice is refused', !!refused, refused || 'it went through a second time');


// 4. the path the app actually calls. The banner posts to a route on the devices router, which is mounted at /repairs
//    (never /devices) — a client that guesses the prefix gets «المسار غير موجود» and the merge never happens.
phDb.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at) VALUES (20,'DV-0020',20,1,'x689','بطارية',40000,40000,'in_repair','2026-10-18T09:00:00.000Z')").run();
phDb.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at) VALUES (21,'DV-0021',21,1,'x689','بطارية',40000,40000,'in_repair','2026-10-18T09:00:00.000Z')").run();
// Same rule as the first pair: two rows are one record only when they carry one identity, never because they look alike.
// DV-0020 and DV-0021 are identical in name, model, fault and price, so the old field match paired them; under the rule
// this branch enforces they are two operations and no pair exists. The plant below is what makes them one record.
const uid20 = (phDb.db.prepare("SELECT u.uid FROM sync_uid u JOIN repairs r ON r.id = u.local_id WHERE u.tbl = 'repairs' AND r.device_code = 'DV-0020'").get() as { uid: string }).uid;
phDb.db.prepare("INSERT INTO sync_uid_peer (tbl, uid, local_id) SELECT 'repairs', ?, id FROM repairs WHERE device_code = 'DV-0021'").run(uid20);
await detectDuplicates(ph);
const second = (await openDuplicates(ph)).find((p) => [p.aLabel, p.bLabel].includes('DV-0020'))!;
check('a second pair is open for the route check', !!second, second ? `${second.aLabel}/${second.bLabel}` : 'none');
const server = createApp({ routers: c.routers, logger: { error: () => undefined } }).listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
const mergedRes = await fetch(`${base}/repairs/duplicates/${second.id}/merge`, { method: 'POST' });
const mergedBody = (await mergedRes.json()) as { data?: { survivorCode?: string } };
check('the merge answers on the path the app calls', mergedRes.status === 200 && !!mergedBody.data?.survivorCode, `${mergedRes.status} ${mergedBody.data?.survivorCode ?? ''}`);
const wrongPath = await fetch(`${base}/devices/duplicates/${second.id}/leave`, { method: 'POST' });
check('and the path it does not serve is the 404 he saw', wrongPath.status === 404, `${wrongPath.status}`);
const leavePair = await detectDuplicates(ph);
check('nothing is left open after both answers', leavePair === 0, `${leavePair} open`);
server.close();

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
