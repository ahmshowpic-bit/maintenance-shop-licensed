// Run: npx tsx tests/sync_compatible_models_smoke.ts — the models an item fits, travelling between the devices.
// item_compatible_models was the one shop table that never left the device. Proven over protocol 2: a row
// entered on one side arrives on the other with its references translated, and deleting it travels as a
// tombstone that is applied, never asked about.
import { makeWorld, claim, pairAndBootstrap, count, checker } from './protocol_harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { openNotices, openConflicts } from '../backend/src/core/sync/conflicts';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO categories (name) VALUES ('بطاريات')");
await pc.db.run("INSERT INTO items (name, name_norm, category_id, sell_price, purchase_price) VALUES ('بطارية X626','بطارية x626',1,25000,15000)");
await pc.db.run("INSERT INTO device_models (name, name_norm, brand) VALUES ('X626','x626','Infinix')");
const pcItem = (await pc.db.get<{ id: number }>("SELECT id FROM items WHERE name = 'بطارية X626'"))!.id;
const pcModel = (await pc.db.get<{ id: number }>("SELECT id FROM device_models WHERE name = 'X626'"))!.id;
await pc.db.run('INSERT INTO item_compatible_models (item_id, device_model_id) VALUES (?, ?)', pcItem, pcModel);
await pairAndBootstrap(pc, phone);

const onPhone = await phone.db.all<{ item_id: number; device_model_id: number }>('SELECT item_id, device_model_id FROM item_compatible_models');
check('the compatible model reaches the phone in the bootstrap', onPhone.length === 1, JSON.stringify(onPhone));
const phItem = (await phone.db.get<{ id: number }>("SELECT id FROM items WHERE name = 'بطارية X626'"))!.id;
const phModel = (await phone.db.get<{ id: number }>("SELECT id FROM device_models WHERE name = 'X626'"))!.id;
check("and it points at the phone's own item and model rows",
  onPhone[0]?.item_id === phItem && onPhone[0]?.device_model_id === phModel, JSON.stringify({ onPhone, phItem, phModel }));

// a second model marked on the phone must reach the computer as an ordinary change
await phone.db.run("INSERT INTO device_models (name, name_norm, brand) VALUES ('A03','a03','Samsung')");
const phModel2 = (await phone.db.get<{ id: number }>("SELECT id FROM device_models WHERE name = 'A03'"))!.id;
await phone.db.run('INSERT INTO item_compatible_models (item_id, device_model_id) VALUES (?, ?)', phItem, phModel2);
await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(pc.db, pc.ctx);
check('a model marked on the phone arrives on the computer',
  (await count(pc.db, 'SELECT COUNT(*) AS n FROM item_compatible_models WHERE deleted_at IS NULL')) === 2);

// deleting one travels as a tombstone and is applied, not asked about
const pcIcm = (await pc.db.get<{ id: number }>('SELECT id FROM item_compatible_models ORDER BY id DESC LIMIT 1'))!.id;
await pc.db.run("UPDATE item_compatible_models SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?", pcIcm); // production soft-delete (inventory.repository)
await firestoreExchange(pc.db, pc.ctx);
await firestoreExchange(phone.db, phone.ctx);
check('a delete on the computer is applied on the phone as a tombstone, not asked about',
  (await openNotices(phone.db)).length === 0 && (await openConflicts(phone.db)).length === 0);
check('and the phone no longer shows that link',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM item_compatible_models WHERE deleted_at IS NULL')) === 1);

await fake.close();
done();
