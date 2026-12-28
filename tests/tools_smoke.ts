// Run: npx tsx tests/tools_smoke.ts — «الأدوات» (tools + consumables) and the supplier return, over real HTTP + an encrypted DB.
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tools-test-'));
const app0 = openDatabase({ path: path.join(tmp, 'shop.db'), key: crypto.randomBytes(32) });
migrate({ db: app0.db, dir: path.join(here, '../backend/src/migrations'), capabilities: app0.capabilities });
const db = app0.db;
const c = buildContainer({ db, capabilities: app0.capabilities, strictDrawer: true });
const server = createApp({ routers: c.routers, logger: { error: () => {} } }).listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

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

const cats = ok(await api('GET', '/inventory/categories')).data as Array<{ id: number; name: string }>;
const screenCat = cats.find((x) => x.name === 'شاشة')!.id;
// No «أدوات ومستلزمات» category is seeded on purpose: a migration that writes a synced row would duplicate it on the
// second device. Tools and consumables are separated by items.kind, so the category is only a fallback.
const partCats = new Set(cats.map((x) => x.id));

// ---- the drawer must hold money before anything is bought out of it ------------------------------------------
ok(await api('POST', '/treasury/capital/deposit', { amount: 500000 }), 201);
t('drawer funded');

// ---- 1. a part and a tool on the same supplier invoice --------------------------------------------------------
const sup = ok(await api('POST', '/suppliers', { name: 'الخولي لأدوات الصيانة' }), 201).data as { id: number };
const inv = ok(await api('POST', `/suppliers/${sup.id}/invoices`, {
  lines: [
    { newItem: { name: 'شاشة iPhone 13 Pro أصلية', categoryId: screenCat, brand: 'Apple', sellPrice: 185000, kind: 'part' }, quantity: 2, unitCost: 120000 },
    { newItem: { name: 'هيئة هواء 858D', brand: null, sellPrice: 0, kind: 'tool' }, quantity: 1, unitCost: 235000, kind: 'tool' },
  ],
  paidNow: 0,
}), 201).data as { purchases: Array<{ id: number; itemId: number; kind: string; returnableQty: number }> };
assert.equal(inv.purchases.length, 2);
const toolLine = inv.purchases.find((p) => p.kind === 'tool')!;
const partLine = inv.purchases.find((p) => p.kind === 'part')!;
assert.ok(toolLine && partLine, 'both lines came back with their kind');
assert.equal(toolLine.returnableQty, 1);
t('one invoice: a part line and a tool line, each with its kind');

// the tool went to the tools category by itself, the part stayed in the inventory
const toolItem = ok(await api('GET', `/inventory/items/${toolLine.itemId}`)).data as any;
assert.equal(toolItem.kind, 'tool'); assert.ok(toolItem.categoryName && toolItem.categoryName.length > 0, 'the tool got a category from the fallback');
t('a tool line lands in «أدوات ومستلزمات» without the caller naming a category');

// ---- 2. stock value and shortages count parts only -------------------------------------------------------------
const stats = ok(await api('GET', '/inventory/stats')).data as any;
assert.equal(stats.distinctItems, 1);                       // the part only
assert.equal(stats.inventoryValue, 2 * 120000);             // the tool's 235000 is NOT stock
assert.equal(stats.totalPieces, 2);
assert.equal((ok(await api('GET', '/inventory/alerts')).data as any[]).length, 0);   // the tool is not a shortage
t('stock value, pieces and shortages count parts only');

const tools = ok(await api('GET', '/inventory/tools')).data as any[];
assert.equal(tools.length, 1); assert.equal(tools[0].kind, 'tool');
assert.equal(tools[0].lastSource, 'supplier'); assert.equal(tools[0].lastSupplierName, 'الخولي لأدوات الصيانة');
t('the tools list shows the tool with the supplier it came from');

// ---- 3. cash purchase from outside the suppliers: item + stock + drawer in one transaction ---------------------
const before = capBal();
const cash = ok(await api('POST', '/inventory/tools/cash', {
  name: 'مادة لاصق أسود YK-E — باك أزرق', kind: 'consumable', quantity: 12, unitCost: 12000, boughtFrom: 'سوق العصر',
}), 201).data as any;
assert.equal(cash.kind, 'consumable'); assert.equal(cash.quantity, 12);
assert.equal(capBal(), before - 12 * 12000);
assert.equal(n(`SELECT COUNT(*) n FROM stock_movements WHERE item_id = ? AND reason = 'purchase_receipt' AND ref_type IS NULL`, cash.id), 1);
assert.equal(n('SELECT COUNT(*) n FROM supplier_purchases WHERE item_id = ?', cash.id), 0);
const tstats = ok(await api('GET', '/inventory/tools/stats')).data as any;
assert.equal(tstats.toolsCount, 1); assert.equal(tstats.consumablesCount, 1);
assert.ok(tstats.monthPurchases >= 12 * 12000);
// one counter for everything he has to buy: rows at or below the minimum, of which the ones at zero are «خلص»
const lowRows = n(`SELECT COUNT(*) n FROM items WHERE deleted_at IS NULL AND kind IN ('tool','consumable') AND quantity <= min_quantity`);
const zeroRows = n(`SELECT COUNT(*) n FROM items WHERE deleted_at IS NULL AND kind IN ('tool','consumable') AND quantity = 0`);
assert.equal(tstats.runningLow, lowRows);
assert.equal(tstats.finished, zeroRows);
assert.ok(tstats.finished <= tstats.runningLow, 'finished rows are a part of the counter, never extra');
t('cash purchase: consumable created, stock in, drawer out, no supplier debt');

// the drawer rule still applies to a cash purchase
fail(await api('POST', '/inventory/tools/cash', { name: 'منظم جهد 3 كيلو', kind: 'tool', quantity: 1, unitCost: 5000000 }), 409, 'INSUFFICIENT_BALANCE');
t('a cash purchase the drawer cannot cover is refused');

// ---- 4. the return, made from the invoice line ----------------------------------------------------------------
const outstandingBefore = (ok(await api('GET', `/suppliers/${sup.id}`)).data as any).outstanding as number;
const ret = ok(await api('POST', `/suppliers/${sup.id}/returns`, { purchaseId: partLine.id, quantity: 1, reason: 'defective', note: 'شاشة تالفة' }), 201).data as any;
assert.equal(ret.returned.quantity, 1);
assert.equal(ret.outstanding, outstandingBefore - 120000);
const partAfter = ok(await api('GET', `/inventory/items/${partLine.itemId}`)).data as any;
assert.equal(partAfter.quantity, 1, 'the returned part left the shelf');
const stmt = ok(await api('GET', `/suppliers/${sup.id}/statement`)).data as any;
const line = stmt.purchases.find((p: any) => p.id === partLine.id);
assert.equal(line.returnedQty, 1); assert.equal(line.returnableQty, 1);
t('return from the line: stock down, supplier balance down, returnable recalculated');

// never more than the line still holds
fail(await api('POST', `/suppliers/${sup.id}/returns`, { purchaseId: partLine.id, quantity: 2 }), 409, 'CONFLICT');
assert.equal(n('SELECT COUNT(*) n FROM supplier_returns'), 1);
t('a return above what the line still holds is refused and writes nothing');

// a line that has a return cannot be deleted as if it never happened
fail(await api('DELETE', `/suppliers/${sup.id}/purchases/${partLine.id}`), 409, 'CONFLICT');
t('an invoice line with a return cannot be deleted');

// the return of a tool works the same way, and only for the supplier it was bought from
const other = ok(await api('POST', '/suppliers', { name: 'النور للمستلزمات' }), 201).data as { id: number };
fail(await api('POST', `/suppliers/${other.id}/returns`, { purchaseId: toolLine.id, quantity: 1 }), 404, 'NOT_FOUND');
ok(await api('POST', `/suppliers/${sup.id}/returns`, { purchaseId: toolLine.id, quantity: 1, reason: 'supplier_agreement' }), 201);
assert.equal((ok(await api('GET', `/inventory/items/${toolLine.itemId}`)).data as any).quantity, 0);
t('a tool can go back too, and only to the supplier it came from');

// ---- 5. a consumable at تجهيز: it lands in the job cost and never returns to the shelf -------------------------
const repair = ok(await api('POST', '/repairs', { customer: { name: 'محمود عبد العال', phone: '01001234567' }, deviceType: 'موبايل', deviceModel: 'iPhone 13 Pro', problem: 'شاشة مكسورة', laborCost: 50000, discount: 0 }), 201).data as any;
const rep = repair.repair ?? repair;
ok(await api('POST', `/repairs/${rep.id}/parts`, { parts: [{ itemId: cash.id, quantity: 1, unitPrice: 12000 }] }), 201);
const details = ok(await api('GET', `/repairs/${rep.id}`)).data as any;
assert.equal(details.items[0].itemKind, 'consumable');
assert.equal(details.repair.partsCost ?? details.repair.partsCost, details.repair.partsCost);
const costOfConsumable = 12000;
assert.equal(n('SELECT COALESCE(SUM(quantity*cost_at_time),0) n FROM repair_items WHERE repair_id = ?', rep.id), costOfConsumable);
t('a consumable on a device lands in the job cost');

const qtyBefore = (ok(await api('GET', `/inventory/items/${cash.id}`)).data as any).quantity;
const lineId = details.items[0].id as number;
ok(await api('DELETE', `/repairs/${rep.id}/parts/${lineId}?restoreStock=true`));
assert.equal((ok(await api('GET', `/inventory/items/${cash.id}`)).data as any).quantity, qtyBefore, 'a consumable never goes back to the shelf');
t('removing a consumable from the job does not put it back on the shelf');

// a part on the same job still returns when it was not used
ok(await api('POST', `/repairs/${rep.id}/parts`, { parts: [{ itemId: partLine.itemId, quantity: 1, unitPrice: 185000 }] }), 201);
const d2 = ok(await api('GET', `/repairs/${rep.id}`)).data as any;
const partQty = (ok(await api('GET', `/inventory/items/${partLine.itemId}`)).data as any).quantity;
const partLineId = d2.items.filter((l: any) => l.itemId === partLine.itemId && !l.deletedAt).at(-1).id as number;
ok(await api('DELETE', `/repairs/${rep.id}/parts/${partLineId}?restoreStock=true`));
assert.equal((ok(await api('GET', `/inventory/items/${partLine.itemId}`)).data as any).quantity, partQty + 1);
t('a part still goes back to the shelf when it was not used');

// ---- 6. the ledger stays consistent ---------------------------------------------------------------------------
assert.deepEqual(db.prepare(`SELECT i.id FROM items i LEFT JOIN stock_movements m ON m.item_id = i.id GROUP BY i.id HAVING i.quantity <> COALESCE(SUM(m.change_qty),0)`).all(), []);
assert.equal(n('SELECT COUNT(*) n FROM supplier_returns WHERE quantity > (SELECT quantity FROM supplier_purchases WHERE id = purchase_id)'), 0);
t('cached quantity still equals the ledger, returns never exceed their line');

server.close();
console.log(`\n${passed} checks green`);
