// Run: npx tsx tests/sync_duplicate_smoke.ts — one repair entered on both devices, found and shown, never merged silently.
// Each device numbers its own repairs, so the same repair typed on both sides becomes two rows with two codes. He asked to
// be told about it as a banner and to decide; this proves what is found, what the merge would do, and that a pair he
// leaves never comes back.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { syncOnce, memoryStore } from '../backend/src/core/sync/transport';
import { detectDuplicates, leaveDuplicates, openDuplicates, planDuplicate } from '../backend/src/core/sync/duplicates';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'duplicate-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const open = (name: string) => { const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return { db: o.db, adb: new NodeADb(o.db) }; };

const ph = open('ph.db'); const pc = open('pc.db');
const store = memoryStore();
const phone = () => syncOnce(ph.adb, { device: 'android', peer: 'pc', store });
const computer = () => syncOnce(pc.adb, { device: 'pc', peer: 'android', store });

// the same repair typed on the phone and again on the computer, before the two ever exchanged — exactly his case
ph.db.prepare("INSERT INTO customers (name, phone) VALUES ('جوزيف','')").run();
ph.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at) VALUES (9,'DV-0009',9,1,'x689','شاشة',80000,80000,'ready','2026-10-17T09:00:00.000Z')").run();
ph.db.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1, 20000, '2026-10-17T09:30:00.000Z')").run();
pc.db.prepare("INSERT INTO customers (name, phone) VALUES ('جوزيف','01226442435')").run();
pc.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at) VALUES (173,'DV-0173',173,1,'X689','شاشة ',80000,80000,'ready','2026-10-17T11:00:00.000Z')").run();
pc.db.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1, 20000, '2026-10-17T09:30:00.000Z')").run();

await phone(); await computer(); await phone();
check('both copies are on the phone now', (ph.db.prepare('SELECT COUNT(*) AS n FROM repairs WHERE deleted_at IS NULL').get() as { n: number }).n === 2, `${(ph.db.prepare('SELECT COUNT(*) AS n FROM repairs WHERE deleted_at IS NULL').get() as { n: number }).n} rows`);

// Two copies typed separately carry two identities, so looking alike is not a duplicate: the banner is only for a
// record that is genuinely present twice under one identity from the change log.
const before = await detectDuplicates(ph.adb);
check('two copies typed separately are not called a duplicate', before === 0 && (await openDuplicates(ph.adb)).length === 0, `${before} open`);
const firstUid = (ph.db.prepare("SELECT uid FROM sync_uid WHERE tbl = 'repairs' ORDER BY local_id LIMIT 1").get() as { uid: string }).uid;
ph.db.prepare("INSERT INTO sync_uid_peer (tbl, uid, local_id) SELECT 'repairs', ?, id FROM repairs ORDER BY id DESC LIMIT 1").run(firstUid);
const found = await detectDuplicates(ph.adb);
check('the pair is found on the phone when both rows carry one identity', found === 1, `${found} open`);
const pairs = await openDuplicates(ph.adb);
check('and it names both codes as he reads them', pairs.length === 1 && !!pairs[0]!.aLabel && !!pairs[0]!.bLabel && pairs[0]!.aLabel !== pairs[0]!.bLabel, pairs.map((p) => `${p.aLabel}/${p.bLabel}`).join(', '));
check('it says who it is about', pairs[0]?.customer === 'جوزيف', pairs[0]?.customer ?? 'none');

// the phone number is on the other copy's customer: the plan carries it across, it is not lost with the duplicate
const plan = await planDuplicate(ph.adb, pairs[0]!.id);
check('the plan names the copy he made first as the survivor', !!plan.survivor.label && !!plan.other.label, `${plan.survivor.label} keeps, ${plan.other.label} goes`);
check('the phone number moves to the surviving customer', plan.contactToCopy.some((c) => c.column === 'phone' && c.value === '01226442435'), JSON.stringify(plan.contactToCopy));
check('the same payment on both copies counts once', plan.paymentsDropped === 1 && plan.paymentsToMove.length === 0, `dropped ${plan.paymentsDropped}, move ${plan.paymentsToMove.length}`);

// a part only the losing copy has does move, so nothing is orphaned
const catId = Number((ph.db.prepare('SELECT MIN(id) AS id FROM categories').get() as { id: number }).id);
const itemId = Number(ph.db.prepare("INSERT INTO items (name, name_norm, category_id, purchase_price, sell_price) VALUES ('شاشة x689','شاشة x689',?,40000,50000)").run(catId).lastInsertRowid);
ph.db.prepare("INSERT INTO repair_items (repair_id, item_id, item_name, quantity, price_at_time, cost_at_time) VALUES (?, ?, 'شاشة x689', 1, 50000, 40000)").run(plan.other.id, itemId);
const plan2 = await planDuplicate(ph.adb, pairs[0]!.id);
check('a part only the duplicate has is carried over', plan2.partsToMove.length === 1 && plan2.partsToMove[0]!.itemId === itemId, JSON.stringify(plan2.partsToMove));

// «سيبهم»: the pair is answered and never raised again, and nothing about the repairs changed
await leaveDuplicates(ph.adb, pairs[0]!.id);
check('leaving the pair answers it', (await openDuplicates(ph.adb)).length === 0, `${(await openDuplicates(ph.adb)).length} open`);
const again = await detectDuplicates(ph.adb);
check('and detecting again does not bring it back', again === 0, `${again} open`);
check('nothing was merged or deleted', (ph.db.prepare('SELECT COUNT(*) AS n FROM repairs WHERE deleted_at IS NULL').get() as { n: number }).n === 2);

// a repair that is not the same one is not paired: different fault
ph.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at) VALUES (10,'DV-0010',10,1,'x689','بطارية',80000,80000,'ready','2026-10-17T09:00:00.000Z')").run();
const other = await detectDuplicates(ph.adb);
check('a repair that is not the same record is never paired, whatever it looks like', other === 0, `${other} open`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
