// Run: npx tsx tests/parties_smoke.ts — customers & suppliers over real HTTP + encrypted DB.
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parties-test-'));
const app0 = openDatabase({ path: path.join(tmp, 'shop.db'), key: crypto.randomBytes(32) });
migrate({ db: app0.db, dir: path.join(here, '../backend/src/migrations'), capabilities: app0.capabilities });
const db = app0.db;
const c = buildContainer({ db, capabilities: app0.capabilities });
const server = createApp({ routers: c.routers, logger: { error: () => {} } }).listen(0);
const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

type Res = { status: number; body: any };
async function api(method: string, url: string, body?: unknown): Promise<Res> {
  const r = await fetch(root + url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
}
const ok = (r: Res, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.body)); assert.equal(r.body.success, true); return r.body; };
const fail = (r: Res, status: number, code: string) => { assert.equal(r.status, status, JSON.stringify(r.body)); assert.equal(r.body.error.code, code, JSON.stringify(r.body)); };
const n = (sql: string, ...p: unknown[]): number => (db.prepare(sql).get(...p) as { n: number }).n;
const capBal = () => n('SELECT COALESCE(SUM(amount),0) n FROM capital_transactions');
let passed = 0; const t = (s: string) => { passed++; console.log(`  ✓ ${s}`); };

// ================= customers =================
const c1 = ok(await api('POST', '/customers', { name: ' أحمد علي ', phone: '010 1234 5678', notes: 'عميل دائم' }), 201).data;
assert.equal(c1.name, 'أحمد علي'); assert.equal(c1.repairsCount, 0); assert.equal(c1.remaining, 0);
fail(await api('POST', '/customers', { name: 'آخر', phone: '01012345678' }), 409, 'CONFLICT');          // same phone, different formatting
fail(await api('POST', '/customers', { name: '  ' }), 422, 'VALIDATION_ERROR');
fail(await api('POST', '/customers', { name: 'x', foo: 1 }), 422, 'VALIDATION_ERROR');
const c2 = ok(await api('POST', '/customers', { name: 'منى سعيد' }), 201).data;
t('create customer; duplicate phone, blank name, unknown key rejected');

assert.equal(ok(await api('GET', '/customers?q=احمد')).data.length, 0);                                  // exact spelling matters (no hamza folding here)
assert.equal(ok(await api('GET', '/customers?q=أحمد')).data.length, 1);
assert.equal(ok(await api('GET', '/customers?q=1234')).data.length, 1);                                  // phone fragment
assert.equal(ok(await api('GET', '/customers?q=a12')).data.length, 0);                                   // letters never match phones
assert.equal(ok(await api('GET', '/customers')).meta.total, 2);
const upd = ok(await api('PATCH', `/customers/${c2.id}`, { phone: '0111 000 0000', notes: null })).data;
assert.equal(upd.phone, '0111 000 0000');
fail(await api('PATCH', `/customers/${c2.id}`, { phone: '01012345678' }), 409, 'CONFLICT');
fail(await api('PATCH', `/customers/${c2.id}`, {}), 422, 'VALIDATION_ERROR');
fail(await api('PATCH', '/customers/9999', { name: 'x' }), 404, 'NOT_FOUND');
t('search by name/phone (letters never match digits), edit, duplicate phone on edit rejected');

// money from repairs: a repair of 500, paid 200 → remaining 300
ok(await api('POST', '/repairs', { customer: { id: c1.id }, deviceType: 'موبايل', laborCost: 50000, paidNow: 20000 }), 201);
const cs = ok(await api('GET', `/customers/${c1.id}`)).data;
assert.equal(cs.repairsCount, 1); assert.equal(cs.totalBilled, 50000); assert.equal(cs.totalPaid, 20000); assert.equal(cs.remaining, 30000);
assert.equal(ok(await api('GET', '/customers?owing=true')).data.length, 1);
assert.deepEqual(ok(await api('GET', '/customers/summary')).data, { count: 2, owingCount: 1, totalRemaining: 30000 });
t('customer money comes from live repairs (billed / paid / remaining); owing filter; summary');

fail(await api('DELETE', `/customers/${c1.id}`), 409, 'CONFLICT');                                       // still owes
ok(await api('DELETE', `/customers/${c2.id}`));
fail(await api('GET', `/customers/${c2.id}`), 404, 'NOT_FOUND');
assert.equal(ok(await api('GET', '/customers')).meta.total, 1);
t('customer who owes cannot be deleted; others soft-delete');

// ================= suppliers =================
const cats = ok(await api('GET', '/inventory/categories')).data as Array<{ id: number; name: string }>;
const item = ok(await api('POST', '/inventory/items', { name: 'شاشة A12', categoryId: cats[0]!.id, purchasePrice: 1, sellPrice: 2, openingQuantity: 0 }), 201).data;

const s1 = ok(await api('POST', '/suppliers', { name: 'مورد الجملة', phone: '0100' }), 201).data;
assert.equal(s1.outstanding, 0);
const cap0 = capBal();

// credit invoice with stock
let r = ok(await api('POST', `/suppliers/${s1.id}/purchases`, { itemId: item.id, quantity: 10, unitCost: 10000 }), 201).data;
assert.equal(r.purchase.totalCost, 100000); assert.equal(r.purchase.itemName, 'شاشة A12'); assert.equal(r.payment, null);
assert.equal(ok(await api('GET', `/inventory/items/${item.id}`)).data.quantity, 10);
assert.equal(capBal(), cap0);
assert.equal(ok(await api('GET', `/suppliers/${s1.id}`)).data.outstanding, 100000);
t('credit invoice: stock +10 (purchase_receipt), debt = total, capital untouched');

// invoice paid partly now (free-text item, no stock)
r = ok(await api('POST', `/suppliers/${s1.id}/purchases`, { itemName: 'لاصق', quantity: 4, unitCost: 5000, paidNow: 8000 }), 201).data;
assert.equal(r.purchase.paidAmount, 8000); assert.equal(r.purchase.remaining, 12000); assert.equal(r.payment.amount, 8000);
assert.equal(capBal(), cap0 - 8000);
const kind = db.prepare(`SELECT kind, amount, ref_type FROM capital_transactions ORDER BY id DESC LIMIT 1`).get() as any;
assert.equal(kind.kind, 'supplier_payment'); assert.equal(kind.amount, -8000); assert.equal(kind.ref_type, 'supplier_payment');
const inv2 = r.purchase.id;
fail(await api('POST', `/suppliers/${s1.id}/purchases`, { itemName: 'x', quantity: 1, unitCost: 100, paidNow: 101 }), 422, 'OVERPAYMENT');
fail(await api('POST', `/suppliers/${s1.id}/purchases`, { quantity: 1, unitCost: 100 }), 422, 'VALIDATION_ERROR');   // no item
fail(await api('POST', `/suppliers/${s1.id}/purchases`, { itemId: 99999, quantity: 1, unitCost: 100 }), 404, 'NOT_FOUND');
assert.equal(n('SELECT COUNT(*) n FROM supplier_purchases'), 2);                                          // failed ones left nothing behind
t('invoice with paidNow: payment + allocation + capital −paid; overpay/no-item/unknown-item refused, atomically');

// settle: 50,000 goes to the OLDEST invoice first
let pay = ok(await api('POST', `/suppliers/${s1.id}/payments`, { amount: 50000, note: 'دفعة' }), 201).data;
assert.deepEqual(pay.allocations.map((a: any) => a.amount), [50000]);
assert.equal(pay.outstanding, 100000 + 20000 - 8000 - 50000);
assert.equal(capBal(), cap0 - 8000 - 50000);
// the rest: 50,000 closes invoice 1, 12,000 closes invoice 2 → spans two invoices
pay = ok(await api('POST', `/suppliers/${s1.id}/payments`, { amount: 62000 }), 201).data;
assert.deepEqual(pay.allocations.map((a: any) => a.amount), [50000, 12000]); assert.equal(pay.outstanding, 0);
fail(await api('POST', `/suppliers/${s1.id}/payments`, { amount: 1 }), 422, 'VALIDATION_ERROR');           // no debt left
t('settlement spreads oldest-first across invoices and leaves capital; no debt → refused');

const dummy = ok(await api('POST', '/suppliers', { name: 'مورد 2' }), 201).data;
ok(await api('POST', `/suppliers/${dummy.id}/purchases`, { itemName: 'شاحن', quantity: 2, unitCost: 3000 }), 201);
fail(await api('POST', `/suppliers/${dummy.id}/payments`, { amount: 6001 }), 422, 'OVERPAYMENT');
assert.equal(capBal(), cap0 - 8000 - 50000 - 62000);                                                      // refused payment moved nothing
t('payment above the debt refused; nothing booked');

// statement + summary
const st = ok(await api('GET', `/suppliers/${s1.id}/statement`)).data;
assert.equal(st.purchases.length, 2); assert.equal(st.payments.length, 3); assert.equal(st.supplier.outstanding, 0);
assert.deepEqual(ok(await api('GET', '/suppliers/summary')).data, { count: 2, owingCount: 1, totalPurchases: 100000 + 20000 + 6000, totalPaid: 120000, outstanding: 6000 });
assert.equal(ok(await api('GET', '/suppliers?owing=true')).data.length, 1);
assert.equal(ok(await api('GET', '/suppliers?q=الجملة')).data.length, 1);
t('statement (invoices + payments), summary, owing filter, search');

// deletes
const extra = ok(await api('POST', `/suppliers/${dummy.id}/purchases`, { itemId: item.id, quantity: 3, unitCost: 100 }), 201).data.purchase;
assert.equal(ok(await api('GET', `/inventory/items/${item.id}`)).data.quantity, 13);
fail(await api('DELETE', `/suppliers/${s1.id}/purchases/${extra.id}`), 404, 'NOT_FOUND');                // wrong supplier
ok(await api('DELETE', `/suppliers/${dummy.id}/purchases/${extra.id}`));
assert.equal(ok(await api('GET', `/inventory/items/${item.id}`)).data.quantity, 10);                     // stock returned
fail(await api('DELETE', `/suppliers/${s1.id}/purchases/${inv2}`), 409, 'CONFLICT');                     // paid invoice
fail(await api('DELETE', `/suppliers/${dummy.id}`), 409, 'SUPPLIER_HAS_DEBT');
// stock already consumed → deleting the invoice that brought it is refused and changes nothing
const usedUp = ok(await api('POST', `/suppliers/${dummy.id}/purchases`, { itemId: item.id, quantity: 5, unitCost: 100 }), 201).data.purchase;
ok(await api('POST', `/inventory/items/${item.id}/adjust`, { newQuantity: 2 }));
fail(await api('DELETE', `/suppliers/${dummy.id}/purchases/${usedUp.id}`), 409, 'INSUFFICIENT_STOCK');
assert.equal(ok(await api('GET', `/suppliers/${dummy.id}`)).data.totalPurchases, 6000 + 500);              // invoice still there
ok(await api('DELETE', `/suppliers/${s1.id}`));
fail(await api('GET', `/suppliers/${s1.id}`), 404, 'NOT_FOUND');
t('delete invoice: unpaid only, stock returned (refused if already used); supplier with debt kept; clean supplier deleted');

// multi-line invoice: existing item + NEW item (created in the inventory) + the same new item again, partly paid
{
  const sup = ok(await api('POST', '/suppliers', { name: 'مورد الفواتير' }), 201).data;
  const cat = cats[0]!.id;
  const before = capBal();
  const invCount = n('SELECT COUNT(*) n FROM items WHERE deleted_at IS NULL');
  const r2 = ok(await api('POST', `/suppliers/${sup.id}/invoices`, {
    lines: [
      { itemId: item.id, quantity: 2, unitCost: 1000 },
      { newItem: { name: 'شاشة Honor X6A', categoryId: cat, brand: 'Honor', sellPrice: 9000 }, quantity: 3, unitCost: 5000 },
      { newItem: { name: 'شاشة honor x6a', categoryId: cat, sellPrice: 9000 }, quantity: 1, unitCost: 5000 },
    ],
    paidNow: 10000, note: 'فاتورة كبيرة',
  }), 201).data;
  assert.equal(r2.purchases.length, 3);
  assert.equal(n('SELECT COUNT(*) n FROM items WHERE deleted_at IS NULL'), invCount + 1);                  // the new item was created ONCE
  const created = ok(await api('GET', '/inventory/items?q=Honor')).data[0];
  assert.equal(created.quantity, 4); assert.equal(created.purchasePrice, 5000); assert.equal(created.sellPrice, 9000); assert.equal(created.brand, 'Honor');
  assert.equal(ok(await api('GET', `/inventory/items/${item.id}`)).data.quantity, 4);                  // was 2 after the stocktaking, +2
  assert.equal(capBal(), before - 10000);
  const alloc = db.prepare(`SELECT purchase_id, amount FROM supplier_payment_allocations WHERE payment_id = (SELECT MAX(id) FROM supplier_payments) ORDER BY id`).all() as any[];
  assert.deepEqual(alloc.map((a) => a.amount), [2000, 8000]);                                      // 2,000 closes line 1, the rest goes to line 2
  assert.equal(ok(await api('GET', `/suppliers/${sup.id}`)).data.outstanding, 2000 + 15000 + 5000 - 10000);
  const cap1 = db.prepare(`SELECT amount, kind FROM capital_transactions ORDER BY id DESC LIMIT 1`).get() as any;
  assert.deepEqual(cap1, { amount: -10000, kind: 'supplier_payment' });                                      // ONE capital row for the whole invoice
  t('invoice with several lines: new item created once in the inventory, stock received, one payment spread over lines');

  const before2 = { items: n('SELECT COUNT(*) n FROM items'), purchases: n('SELECT COUNT(*) n FROM supplier_purchases'), cap: capBal() };
  fail(await api('POST', `/suppliers/${sup.id}/invoices`, { lines: [{ newItem: { name: 'صنف مؤقت', categoryId: cat, sellPrice: 1 }, quantity: 1, unitCost: 100 }, { itemId: 99999, quantity: 1, unitCost: 100 }], paidNow: 100 }), 404, 'NOT_FOUND');
  assert.deepEqual({ items: n('SELECT COUNT(*) n FROM items'), purchases: n('SELECT COUNT(*) n FROM supplier_purchases'), cap: capBal() }, before2);   // nothing, not even the new item
  fail(await api('POST', `/suppliers/${sup.id}/invoices`, { lines: [{ newItem: { name: 'x', categoryId: 99999, sellPrice: 1 }, quantity: 1, unitCost: 100 }] }), 422, 'VALIDATION_ERROR');
  fail(await api('POST', `/suppliers/${sup.id}/invoices`, { lines: [] }), 422, 'VALIDATION_ERROR');
  fail(await api('POST', `/suppliers/${sup.id}/invoices`, { lines: [{ itemId: item.id, itemName: 'x', quantity: 1, unitCost: 100 }] }), 422, 'VALIDATION_ERROR');   // two ways to name the item
  fail(await api('POST', `/suppliers/${sup.id}/invoices`, { lines: [{ itemId: item.id, quantity: 1, unitCost: 100 }], paidNow: 101 }), 422, 'OVERPAYMENT');
  t('a failing line rolls back the whole invoice (including the new item); bad input refused');
}

// integrity
assert.deepEqual(db.prepare(`SELECT i.id FROM items i LEFT JOIN stock_movements m ON m.item_id=i.id GROUP BY i.id HAVING i.quantity <> COALESCE(SUM(m.change_qty),0)`).all(), []);
assert.equal(n(`SELECT COUNT(*) n FROM supplier_purchases WHERE paid_amount <> COALESCE((SELECT SUM(amount) FROM supplier_payment_allocations a WHERE a.purchase_id = supplier_purchases.id),0)`), 0);
assert.equal(n(`SELECT COALESCE(SUM(-amount),0) n FROM capital_transactions WHERE kind='supplier_payment'`), n('SELECT COALESCE(SUM(amount),0) n FROM supplier_payments'));
t('stock == ledger, paid_amount == allocations, capital supplier_payment == payments');

server.close();
console.log(`\nparties_smoke: ALL ${passed} GROUPS PASSED`);
