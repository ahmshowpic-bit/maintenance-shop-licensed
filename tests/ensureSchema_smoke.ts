// Run: npx tsx tests/ensureSchema_smoke.ts — a database that carries the TABLES only (old Android file) gets its missing views / triggers / indexes / search table back.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildContainer } from '../backend/src/container';
import { openDatabase, type Db } from '../backend/src/core/database/connection';
import { ensureSchemaObjects } from '../backend/src/core/database/ensureSchema';
import type { KeyringRecord } from '../backend/src/core/database/keyManager';
import { migrate } from '../backend/src/core/database/migrator';
import { stageRestore } from '../backend/src/core/database/restore';
import { writeBackup } from '../backend/src/modules/settings/backupFormat';
import { seedItems, seedRepairs } from '../backend/src/dev/seed';

const dir = path.join(path.dirname(new URL(import.meta.url).pathname), '../backend/src/migrations');
const key = Buffer.alloc(32, 9);
let passed = 0; const t = (s: string) => { passed++; console.log(`  ✓ ${s}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ens-'));
const objs = (db: Db, type: string): string[] => (db.prepare(`SELECT name FROM sqlite_master WHERE type=? AND name NOT LIKE 'sqlite_%' ORDER BY name`).all(type) as Array<{ name: string }>).map((r) => r.name);
const all = (db: Db) => ({ views: objs(db, 'view'), triggers: objs(db, 'trigger'), indexes: objs(db, 'index') });

// healthy database with demo data
const healthy = openDatabase({ path: path.join(tmp, 'healthy.db'), key });
migrate({ db: healthy.db, dir, capabilities: healthy.capabilities });
const c = buildContainer({ db: healthy.db, capabilities: healthy.capabilities });
seedItems(c, healthy.db, healthy.capabilities); seedRepairs(c);
const want = all(healthy.db);
assert.ok(want.views.includes('v_repair_financials') && want.triggers.length >= 20 && want.indexes.length >= 30);
const money = (db: Db) => ({
  fin: db.prepare('SELECT * FROM v_repair_financials ORDER BY 1').all(),
  sup: db.prepare('SELECT * FROM v_supplier_balances ORDER BY 1').all(),
  stock: db.prepare('SELECT * FROM v_item_stock_status ORDER BY 1').all(),
});
const goodMoney = money(healthy.db);
assert.ok(goodMoney.fin.length > 0);
t('setup: healthy database with demo data');

// the same data, TABLES ONLY: copy the file, then drop every view / trigger / index / the search table
const bare = openDatabase({ path: path.join(tmp, 'bare.db'), key });
healthy.db.pragma('wal_checkpoint(TRUNCATE)'); healthy.close();
bare.close(); fs.copyFileSync(path.join(tmp, 'healthy.db'), path.join(tmp, 'bare.db'));
const db = openDatabase({ path: path.join(tmp, 'bare.db'), key });
for (const v of objs(db.db, 'view')) db.db.exec(`DROP VIEW "${v}"`);
for (const x of objs(db.db, 'trigger')) db.db.exec(`DROP TRIGGER "${x}"`);
for (const x of objs(db.db, 'index')) { try { db.db.exec(`DROP INDEX "${x}"`); } catch { /* auto index */ } }
db.db.exec('DROP TABLE IF EXISTS items_fts');
assert.throws(() => db.db.prepare('SELECT 1 FROM v_repair_financials').get(), /no such table/);
assert.equal(migrate({ db: db.db, dir, capabilities: db.capabilities }).applied.length, 0);       // the migrator alone does NOT bring them back
t('a tables-only file: the migrator applies nothing and v_repair_financials is missing');

const r1 = ensureSchemaObjects(db.db, dir, db.capabilities);
assert.deepEqual(r1.failed, []); assert.deepEqual(r1.mismatched, []);
assert.deepEqual(all(db.db), want);
assert.ok(r1.created.includes('items_fts'));
t('ensureSchemaObjects recreates every missing view, trigger, index and the search table');

assert.deepEqual(money(db.db), goodMoney);
const st = db.db.prepare('SELECT search_text s FROM items WHERE search_text IS NOT NULL AND length(search_text) >= 4 LIMIT 1').get() as { s: string };
const probe = st.s.slice(0, 4).replace(/"/g, '');
const nFts = (db2: Db) => (db2.prepare('SELECT COUNT(*) n FROM items_fts WHERE items_fts MATCH ?').get(`"${probe}"`) as { n: number }).n;
assert.ok(nFts(db.db) > 0, 'search table is filled again');
t('financial numbers (repairs, suppliers, stock) are identical to the healthy database; search works again');

// the triggers really work: a stock movement changes the quantity
const item = db.db.prepare('SELECT id, quantity FROM items ORDER BY id LIMIT 1').get() as { id: number; quantity: number };
const cols = (db.db.prepare('PRAGMA table_info(stock_movements)').all() as Array<{ name: string; notnull: number; dflt_value: unknown }>);
const sm = db.db.prepare(`SELECT * FROM stock_movements ORDER BY id LIMIT 1`).get() as Record<string, unknown> | undefined;
assert.ok(sm, 'demo data has stock movements');
const row = { ...sm }; delete row.id;
const names = Object.keys(row); row.item_id = item.id; row.quantity_delta = 3; row.delta = 3;
const useCols = names.filter((n) => cols.some((c2) => c2.name === n));
const deltaCol = cols.find((c2) => /delta|qty|quantity/i.test(c2.name) && c2.name !== 'item_id')?.name;
assert.ok(deltaCol);
const vals = useCols.map((n) => (n === 'item_id' ? item.id : n === deltaCol ? 3 : row[n]));
db.db.prepare(`INSERT INTO stock_movements (${useCols.join(',')}) VALUES (${useCols.map(() => '?').join(',')})`).run(...vals);
const after = db.db.prepare('SELECT quantity FROM items WHERE id=?').get(item.id) as { quantity: number };
assert.equal(after.quantity, item.quantity + 3);
assert.throws(() => db.db.prepare('UPDATE stock_movements SET note = note WHERE id = (SELECT MAX(id) FROM stock_movements)').run(), /.+/);   // the no-update guard is back too
t('the triggers work again: a stock movement updates the quantity, movements cannot be edited');

const r2 = ensureSchemaObjects(db.db, dir, db.capabilities);
assert.deepEqual(r2.created, []); assert.deepEqual(r2.mismatched, []);
t('running it again changes nothing');

// same name, different definition: left alone and reported
db.db.exec('DROP VIEW v_item_stock_status'); db.db.exec('CREATE VIEW v_item_stock_status AS SELECT id AS item_id FROM items');
const r3 = ensureSchemaObjects(db.db, dir, db.capabilities);
assert.deepEqual(r3.mismatched, ['v_item_stock_status']); assert.deepEqual(r3.created, []);
assert.match((db.db.prepare(`SELECT sql FROM sqlite_master WHERE name='v_item_stock_status'`).get() as { sql: string }).sql, /AS item_id FROM items/);
t('an existing object with a different definition is not touched, only reported');
db.close();

// through the real restore path: a tables-only backup is staged WITH its objects (the live data is never touched)
{
  fs.copyFileSync(path.join(tmp, 'healthy.db'), path.join(tmp, 'bare2.db'));
  const bare2 = openDatabase({ path: path.join(tmp, 'bare2.db'), key });
  for (const v of objs(bare2.db, 'view')) bare2.db.exec(`DROP VIEW "${v}"`);
  for (const x of objs(bare2.db, 'trigger')) bare2.db.exec(`DROP TRIGGER "${x}"`);
  for (const x of objs(bare2.db, 'index')) { try { bare2.db.exec(`DROP INDEX "${x}"`); } catch { /* auto index */ } }
  bare2.db.exec('DROP TABLE IF EXISTS items_fts'); bare2.db.pragma('wal_checkpoint(TRUNCATE)');
  assert.deepEqual(all(bare2.db).views, []);
  bare2.close();
  const msbak = path.join(tmp, 'tables-only.msbak');
  writeBackup({ dbPath: path.join(tmp, 'bare2.db'), outPath: msbak, key, password: '4321' });
  const dataDir = path.join(tmp, 'pc'); fs.mkdirSync(dataDir);
  stageRestore({ dataDir, backupFile: msbak, password: '4321', sourceName: 'tables-only.msbak', sealKey: () => ({}) as KeyringRecord, migrationsDir: dir });
  const staged = openDatabase({ path: path.join(dataDir, 'restore', 'shop.db'), key, readonly: true });
  assert.deepEqual(all(staged.db), want);
  assert.deepEqual(money(staged.db), goodMoney);
  staged.close();
  assert.deepEqual(fs.readdirSync(path.join(dataDir, 'restore')).sort(), ['pending.json', 'shop.db']);          // no leftover -wal / -shm
  t('stageRestore on a tables-only backup: the staged copy has every object, same numbers, no stray files');
}

console.log(`\nensureSchema_smoke: ALL ${passed} GROUPS PASSED`);
