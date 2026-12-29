// Run: npx tsx tests/inventory_smoke.ts  — inventory API over real HTTP + encrypted DB.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../backend/src/app';
import { buildContainer } from '../backend/src/container';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-test-'));
const app0 = openDatabase({ path: path.join(tmp, 'shop.db'), key: crypto.randomBytes(32) });
migrate({ db: app0.db, dir: path.join(here, '../backend/src/migrations'), capabilities: app0.capabilities });
const db = app0.db;
const c = buildContainer({ db, capabilities: app0.capabilities });
const server = createApp({ routers: c.routers, logger: { error: () => {} } }).listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/inventory`;

type Res = { status: number; body: any };
async function api(method: string, url: string, body?: unknown): Promise<Res> {
  const r = await fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
}
const ok = (r: Res, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.body)); assert.equal(r.body.success, true); return r.body; };
const fail = (r: Res, status: number, code: string) => { assert.equal(r.status, status, JSON.stringify(r.body)); assert.equal(r.body.error.code, code, JSON.stringify(r.body)); };
const n = (sql: string, ...p: unknown[]): number => (db.prepare(sql).get(...p) as { n: number }).n;
const capBal = () => n('SELECT COALESCE(SUM(amount),0) n FROM capital_transactions');
let passed = 0; const t = (s: string) => { passed++; console.log(`  ✓ ${s}`); };

const cats = ok(await api('GET', '/categories')).data as Array<{ id: number; name: string }>;
const screenCat = cats.find((x) => x.name === 'شاشة')!.id;
const battCat = cats.find((x) => x.name === 'بطارية')!.id;

// create with opening stock + models by name
const created = ok(await api('POST', '/items', {
  name: 'شاشة A12', categoryId: screenCat, brand: 'Samsung', internalCode: 'S-A12', minQuantity: 2,
  purchasePrice: 10000, sellPrice: 25000, screenType: 'OLED', hasFrame: true, compatibleModels: ['A12', 'A 12 Core'], openingQuantity: 5,
}), 201).data;
assert.equal(created.quantity, 5); assert.equal(created.compatibleModels.length, 2);
assert.equal(n('SELECT COUNT(*) n FROM stock_movements WHERE item_id=? AND reason=\'opening_balance\'', created.id), 1);
t('create item with opening balance + compatible models');

fail(await api('POST', '/items', { name: 'x', categoryId: screenCat, internalCode: 'S-A12', purchasePrice: 1, sellPrice: 2 }), 409, 'CONFLICT');
fail(await api('POST', '/items', { name: 'x', categoryId: 99999, purchasePrice: 1, sellPrice: 2 }), 422, 'VALIDATION_ERROR');
fail(await api('POST', '/items', { name: 'x', categoryId: screenCat, purchasePrice: 1.5, sellPrice: 2 }), 422, 'VALIDATION_ERROR');
fail(await api('POST', '/items', { name: 'x', categoryId: screenCat, purchasePrice: 1, sellPrice: 2, quantity: 9 }), 422, 'VALIDATION_ERROR');
t('rejects duplicate code, unknown category, fractional piastres, direct quantity');

const b = ok(await api('POST', '/items', { name: 'بطارية Note 8', categoryId: battCat, purchasePrice: 5000, sellPrice: 12000, openingQuantity: 1 }), 201).data;
const list = ok(await api('GET', '/items?pageSize=10'));
assert.equal(list.meta.total, 2);
assert.equal(ok(await api('GET', '/items?status=low')).data.length, 1);                         // battery: qty 1 <= min 1
assert.equal(ok(await api('GET', `/items?categoryId=${screenCat}`)).data.length, 1);
assert.equal(ok(await api('GET', '/items?q=a12')).data.length, 1);
const browse = ok(await api('GET', '/items/search?q=&limit=5')).data;                          // nothing typed → the most used items (invoice picker)
assert.equal(browse.length, 2); assert.equal(typeof browse[0].purchasePrice, 'number');
t('list, filters (status, category, search), empty search browses with purchasePrice');
// The تجهيز parts picker asks for kinds: ['part','consumable'], which axios sends as kinds[]=part&kinds[]=consumable.
// Both wire forms must answer the same rows — the bracketed one used to be rejected as an unknown key (422 → «تعذّر تحميل القطع»).
const bracket = ok(await api('GET', '/items/search?q=&kinds%5B%5D=part&kinds%5B%5D=consumable&limit=30')).data;
const comma = ok(await api('GET', '/items/search?q=&kinds=part,consumable&limit=30')).data;
assert.deepEqual(bracket.map((x: { id: number }) => x.id).sort(), comma.map((x: { id: number }) => x.id).sort());
t('the repairs parts picker answers the axios kinds[] form and the comma form identically');

const upd = ok(await api('PATCH', `/items/${created.id}`, { sellPrice: 27000, compatibleModels: ['A12'] })).data;
assert.equal(upd.sellPrice, 27000); assert.equal(upd.compatibleModels.length, 1); assert.equal(upd.quantity, 5);
fail(await api('PATCH', `/items/${created.id}`, {}), 422, 'VALIDATION_ERROR');
fail(await api('PATCH', '/items/99999', { sellPrice: 1 }), 404, 'NOT_FOUND');
t('update item (quantity untouched), empty patch rejected, 404');

// adjust (stocktaking)
const adj = ok(await api('POST', `/items/${created.id}/adjust`, { newQuantity: 3, note: 'جرد' })).data;
assert.equal(adj.quantity, 3);
fail(await api('POST', `/items/${created.id}/adjust`, { newQuantity: 3 }), 422, 'VALIDATION_ERROR');
const mv = ok(await api('GET', `/items/${created.id}/movements`));
assert.deepEqual(mv.data.map((m: any) => m.reason), ['adjustment', 'opening_balance']); assert.equal(mv.data[0].changeQty, -2);
t('stocktaking books the difference as an adjustment movement');

// purchase from capital (rule 2a)
const before = capBal();
const p = ok(await api('POST', `/items/${created.id}/purchase`, { quantity: 4, unitCost: 11000, note: 'من السوق' }), 201).data;
assert.equal(p.quantity, 7); assert.equal(p.purchasePrice, 11000);
assert.equal(capBal(), before - 44000);
const row = db.prepare(`SELECT kind, amount, ref_type, ref_id FROM capital_transactions ORDER BY id DESC LIMIT 1`).get() as any;
assert.equal(row.kind, 'stock_purchase'); assert.equal(row.ref_type, 'stock_movement');
assert.equal(n('SELECT COUNT(*) n FROM supplier_purchases'), 0);
t('purchase from capital: stock +, capital −total, stock_purchase ref=movement, no supplier_purchases');

// atomicity: a failing purchase leaves nothing behind
const mvCount = n('SELECT COUNT(*) n FROM stock_movements');
fail(await api('POST', '/items/99999/purchase', { quantity: 1, unitCost: 100 }), 404, 'NOT_FOUND');
assert.equal(n('SELECT COUNT(*) n FROM stock_movements'), mvCount);
t('failed purchase writes nothing');

// stats / alerts / brands / models
const st = ok(await api('GET', '/stats')).data;
assert.equal(st.distinctItems, 2); assert.equal(st.totalPieces, 8); assert.equal(st.inventoryValue, 7 * 11000 + 1 * 5000); assert.equal(st.lowStock, 1);
assert.equal(ok(await api('GET', '/alerts')).data.length, 1);
assert.deepEqual(ok(await api('GET', '/brands')).data, ['Samsung']);
assert.equal(ok(await api('GET', '/models?q=a1')).data.length, 2);
t('stats, alerts, brands, model suggestions');

// categories
const nc = ok(await api('POST', '/categories', { name: 'لوحات' }), 201).data;
fail(await api('POST', '/categories', { name: 'لوحات' }), 409, 'CONFLICT');
assert.equal(ok(await api('PATCH', `/categories/${nc.id}`, { name: 'لوحات أم' })).data.name, 'لوحات أم');
fail(await api('DELETE', `/categories/${screenCat}`), 409, 'CONFLICT');                      // system
ok(await api('DELETE', `/categories/${nc.id}`));
assert.ok(!(ok(await api('GET', '/categories')).data as any[]).some((x) => x.id === nc.id));
const used = ok(await api('POST', '/categories', { name: 'مؤقت' }), 201).data;
ok(await api('POST', '/items', { name: 'قطعة', categoryId: used.id, purchasePrice: 1, sellPrice: 2 }), 201);
fail(await api('DELETE', `/categories/${used.id}`), 409, 'CONFLICT');
t('categories: create/rename/deactivate; system & in-use are protected');

// delete + repairs contract untouched
ok(await api('DELETE', `/items/${b.id}`));
fail(await api('GET', `/items/${b.id}`), 404, 'NOT_FOUND');
assert.equal(ok(await api('GET', '/items/search?q=بطارية')).data.length, 0);
t('soft delete hides the item from list/search/details');

// integrity
assert.deepEqual(db.prepare(`SELECT i.id FROM items i LEFT JOIN stock_movements m ON m.item_id=i.id GROUP BY i.id HAVING i.quantity <> COALESCE(SUM(m.change_qty),0)`).all(), []);
t('items.quantity == ledger sum for every item');

server.close();
console.log(`\ninventory_smoke: ALL ${passed} GROUPS PASSED`);
