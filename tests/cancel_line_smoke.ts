// Run: npx tsx tests/cancel_line_smoke.ts — an invoice line is cancelled, never deleted, and the same name is one item.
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cancel-test-'));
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
const one = <T>(sql: string, ...p: unknown[]): T => db.prepare(sql).get(...p) as T;
let passed = 0; const t = (s: string) => { passed++; console.log(`  ✓ ${s}`); };

const cats = ok(await api('GET', '/inventory/categories')).data as Array<{ id: number; name: string }>;
const cat = cats[0].id;
ok(await api('POST', '/treasury/capital/deposit', { amount: 2000000 }), 201);

// ---- 1. a line that is cancelled stays in the statement, its stock goes back out, the item stays --------------------
const supA = ok(await api('POST', '/suppliers', { name: 'مورد السوكتات' }), 201).data as { purchase: { id: number } };
const inv = ok(await api('POST', `/suppliers/${supA.id}/invoices`, {
  lines: [{ newItem: { name: 'سوكت دش أبيض', categoryId: cat, brand: null, sellPrice: 5000, kind: 'part' }, quantity: 5, unitCost: 3000 }],
}), 201).data as { purchases: Array<{ id: number; itemId: number }> };
const lineId = inv.purchases[0].id;
const itemId = inv.purchases[0].itemId;
const qty = () => one<{ quantity: number }>('SELECT quantity FROM items WHERE id = ?', itemId).quantity;
const outstanding = async () => (ok(await api('GET', `/suppliers/${supA.id}/statement`)).data as { supplier: { outstanding: number } }).supplier.outstanding;
assert.equal(qty(), 5); assert.equal(await outstanding(), 15000);

ok(await api('DELETE', `/suppliers/${supA.id}/purchases/${lineId}`));
const st1 = ok(await api('GET', `/suppliers/${supA.id}/statement`)).data as { purchases: Array<{ id: number; cancelledAt: string | null; itemName: string }>; supplier: { outstanding: number } };
const kept = st1.purchases.find((p) => p.id === lineId);
assert.ok(kept, 'the cancelled line is still in the statement');
assert.ok(kept!.cancelledAt, 'the cancelled line carries the date it was cancelled');
assert.equal(st1.purchases.length, 1);
assert.equal(qty(), 0, 'the quantity it brought in came back out of stock');
assert.equal(st1.supplier.outstanding, 0, 'a cancelled line is not a debt');
assert.equal(one<{ deleted_at: string | null }>('SELECT deleted_at FROM items WHERE id = ?', itemId).deleted_at, null, 'the item itself is still in المخزون');
t('cancel: the line stays marked «ملغي», the stock comes out, the item stays');

// a cancelled line cannot be cancelled again
fail(await api('DELETE', `/suppliers/${supA.id}/purchases/${lineId}`), 404, 'NOT_FOUND');
t('a cancelled line is not cancelled twice');

// ---- 2. the cancelled line can be brought back ----------------------------------------------------------------
ok(await api('POST', `/suppliers/${supA.id}/purchases/${lineId}/restore`));
const st2 = ok(await api('GET', `/suppliers/${supA.id}/statement`)).data as { purchases: Array<{ id: number; cancelledAt: string | null }>; supplier: { outstanding: number } };
assert.equal(st2.purchases.find((p) => p.id === lineId)!.cancelledAt, null);
assert.equal(qty(), 5, 'the stock went back in');
assert.equal(st2.supplier.outstanding, 15000, 'and the debt counts it again');
t('restore: the line comes back, the stock and the debt with it');

// ---- 3. a cash purchase reuses the tool of the same name ------------------------------------------------------
const first = ok(await api('POST', '/inventory/tools/cash', { name: 'هيئة هواء 858D', kind: 'tool', quantity: 1, unitCost: 235000 }), 201).data as { purchase: { id: number } };
const second = ok(await api('POST', '/inventory/tools/cash', { name: 'هيئة هواء 858D', kind: 'tool', quantity: 2, unitCost: 240000 }), 201).data as { purchase: { id: number } };
assert.equal(second.id, first.id, 'the second cash purchase went onto the same tool, not a new row');
assert.equal(one<{ quantity: number }>('SELECT quantity FROM items WHERE id = ?', first.id).quantity, 3);
assert.equal(one<{ purchase_price: number }>('SELECT purchase_price FROM items WHERE id = ?', first.id).purchase_price, 240000, 'the price follows the latest purchase');
t('cash purchase: the same name and kind is the same tool');

// ---- 4. a supplier invoice line typed as a new item matches the whole inventory -------------------------------
const supB = ok(await api('POST', '/suppliers', { name: 'مورد تاني' }), 201).data as { purchase: { id: number } };
const inv2 = ok(await api('POST', `/suppliers/${supB.id}/invoices`, {
  lines: [{ newItem: { name: 'سوكت دش أبيض', categoryId: cat, brand: null, sellPrice: 5000, kind: 'part' }, quantity: 5, unitCost: 3200 }],
}), 201).data as { purchases: Array<{ itemId: number }> };
assert.equal(inv2.purchases[0].itemId, itemId, 'the same name bought from another supplier is the same item');
assert.equal(qty(), 10);
assert.equal(one<{ n: number }>("SELECT COUNT(*) n FROM items WHERE name LIKE 'سوكت دش أبيض%' AND deleted_at IS NULL").n, 1, 'one item row, not two');
t('invoice line: a new item matches across the whole inventory, not only inside one invoice');

// ---- 5. the statement is newest first, and within one day the line entered last comes first ---------------
// He hit this: a line entered today with an earlier time of day landed in the middle of today's rows.
const a1 = ok(await api('POST', `/suppliers/${supA.id}/purchases`, { itemId, quantity: 1, unitCost: 3000, purchasedAt: '2026-12-28T09:00:00.000Z' }), 201).data as { purchase: { id: number } };
const a2 = ok(await api('POST', `/suppliers/${supA.id}/purchases`, { itemId, quantity: 1, unitCost: 3000, purchasedAt: '2026-12-28T08:00:00.000Z' }), 201).data as { purchase: { id: number } };
const order = (ok(await api('GET', `/suppliers/${supA.id}/statement`)).data as { purchases: Array<{ id: number; purchasedAt: string }> }).purchases.map((p) => p.id);
assert.equal(order[0], a2.purchase.id, 'the line entered last is at the top of its day, even with an earlier time of day');
assert.equal(order[1], a1.purchase.id);
t('the statement is newest first, and within a day the last line entered comes first');

// ---- 6. the ledger and the balances still agree ---------------------------------------------------------------
const ledger = one<{ n: number }>('SELECT COALESCE(SUM(change_qty),0) n FROM stock_movements WHERE item_id = ?', itemId).n;
assert.equal(ledger, qty(), 'stock_movements still add up to the quantity');
t('stock == ledger after a cancel and a restore');

console.log(`\ncancel_line_smoke: ${passed} checks green`);
server.close();
