// Run: npx tsx tests/sync_compatible_models_smoke.ts — the models an item fits, travelling between the devices.
// Migration 040 gave the table a row id and journal triggers: it was the one shop table that never left the device, so a
// model marked on the computer was invisible on the phone. Proven over the queue: a row entered on one side arrives on the
// other with its references translated, and deleting it travels as a delete notice.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { createFirestoreClient } from '../backend/src/core/sync/firestoreClient';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { openNotices } from '../backend/src/core/sync/conflicts';
import { fakeFirestore } from './firestore_fake';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'icm-'));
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

// the item and the model are entered on the phone, with one compatible model
ph.db.prepare("INSERT INTO categories (name) VALUES ('بطاريات')").run();
ph.db.prepare("INSERT INTO items (name, name_norm, category_id, sell_price, purchase_price) VALUES ('بطارية X626','بطارية x626',1,25000,15000)").run();
ph.db.prepare("INSERT INTO device_models (name, name_norm, brand) VALUES ('X626','x626','Infinix')").run();
ph.db.prepare('INSERT INTO item_compatible_models (item_id, device_model_id) VALUES (1,1)').run();
await phone(); await computer();
const onPc = pc.db.prepare('SELECT item_id, device_model_id FROM item_compatible_models').all() as Array<{ item_id: number; device_model_id: number }>;
check('the compatible model reaches the computer', onPc.length === 1, JSON.stringify(onPc));
const pcItem = (pc.db.prepare("SELECT id FROM items WHERE name = 'بطارية X626'").get() as { id: number }).id;
const pcModel = (pc.db.prepare("SELECT id FROM device_models WHERE name = 'X626'").get() as { id: number }).id;
check('and it points at the computer\'s own item and model rows', onPc[0]?.item_id === pcItem && onPc[0]?.device_model_id === pcModel, JSON.stringify({ onPc, pcItem, pcModel }));

// a second model marked on the computer must reach the phone
pc.db.prepare("INSERT INTO device_models (name, name_norm, brand) VALUES ('A03','a03','Samsung')").run();
const pcModel2 = (pc.db.prepare("SELECT id FROM device_models WHERE name = 'A03'").get() as { id: number }).id;
pc.db.prepare('INSERT INTO item_compatible_models (item_id, device_model_id) VALUES (?,?)').run(pcItem, pcModel2);
await computer(); await phone();
check('a model marked on the computer arrives on the phone', (ph.db.prepare('SELECT COUNT(*) AS n FROM item_compatible_models').get() as { n: number }).n === 2,
  JSON.stringify(ph.db.prepare('SELECT item_id, device_model_id FROM item_compatible_models').all()));

// deleting one travels as a notice, never as a silent delete
const phIcm = (ph.db.prepare('SELECT id FROM item_compatible_models ORDER BY id DESC LIMIT 1').get() as { id: number }).id;
pc.db.prepare('DELETE FROM item_compatible_models WHERE id = ?').run((pc.db.prepare('SELECT id FROM item_compatible_models ORDER BY id DESC LIMIT 1').get() as { id: number }).id);
await computer(); await phone();
const notices = await openNotices(ph.adb);
// a delete travels as a tombstone and is applied on the other device, not asked about
check('a delete on the computer is applied on the phone as a tombstone, not asked about', !notices.some((n) => n.tbl === 'item_compatible_models'),
  JSON.stringify(notices.map((n) => n.tbl)));
check('and the phone no longer shows that link', (ph.db.prepare('SELECT COUNT(*) AS n FROM item_compatible_models WHERE id = ? AND deleted_at IS NULL').get(phIcm) as { n: number }).n === 0,
  JSON.stringify(ph.db.prepare('SELECT id, deleted_at FROM item_compatible_models WHERE id = ?').all(phIcm)));

await fake.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
