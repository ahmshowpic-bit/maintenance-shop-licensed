// Run: npx tsx tests/drawer_smoke.ts   (the drawer pays for stock and suppliers; a shortfall needs an explicit source; balance adjust still works)
// Real stack: encrypted SQLCipher file (better-sqlite3-multiple-ciphers) + real Express server + real HTTP calls.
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
import { createDevicesModule } from '../backend/src/modules/devices/devices.module';
import { SequenceRepository } from '../backend/src/core/database/coreRepositories';
import { TransactionManager } from '../backend/src/core/database/transaction';
import { CategoryRepository, DeviceModelRepository, ItemRepository, StockMovementRepository } from '../backend/src/modules/inventory/inventory.repository';
import { CapitalRepository, ProfitRepository } from '../backend/src/modules/treasury/treasury.repository';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-test-'));
const dbPath = path.join(tmp, 'shop.db');
const key = crypto.randomBytes(32);

const app0 = openDatabase({ path: dbPath, key });
migrate({ db: app0.db, dir: path.join(here, '../backend/src/migrations'), capabilities: app0.capabilities });
const db = app0.db;
const c = buildContainer({ db, capabilities: app0.capabilities, strictDrawer: true });
const tx = c.tx;

// ---------------------------------------------------------------- tiny helpers
const errors: unknown[] = [];
const server = createApp({ routers: c.routers, logger: { error: (o) => errors.push(o) } }).listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
type Res = { status: number; body: any };
async function api(method: string, url: string, body?: unknown, rawBody?: string): Promise<Res> {
  const r = await fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: rawBody ?? (body === undefined ? undefined : JSON.stringify(body)) });
  return { status: r.status, body: await r.json() };
}
const ok = (r: Res, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.body)); assert.equal(r.body.success, true); return r.body; };
const fail = (r: Res, status: number, code: string) => { assert.equal(r.status, status, JSON.stringify(r.body)); assert.equal(r.body.success, false); assert.equal(r.body.error.code, code, JSON.stringify(r.body)); return r.body.error; };
const n = (sql: string, ...p: unknown[]): number => (db.prepare(sql).get(...p) as { n: number }).n;
const capBal = () => n('SELECT COALESCE(SUM(amount),0) n FROM capital_transactions');
const profBal = () => n('SELECT COALESCE(SUM(amount),0) n FROM profit_transactions');
const capRows = () => n('SELECT COUNT(*) n FROM capital_transactions');
const profRows = () => n('SELECT COUNT(*) n FROM profit_transactions');
const qty = (id: number) => n('SELECT quantity n FROM items WHERE id = ?', id);
const counts = () => ({ repairs: n('SELECT COUNT(*) n FROM repairs'), customers: n('SELECT COUNT(*) n FROM customers'), movements: n('SELECT COUNT(*) n FROM stock_movements'), seq: n(`SELECT value n FROM sequences WHERE name='device_code'`) });
let passed = 0; const t = (name: string) => { passed++; console.log(`  ✓ ${name}`); };

// ---------------------------------------------------------------- seed inventory (inventory API is a later step)
const cats = new CategoryRepository(db), models = new DeviceModelRepository(db), items = new ItemRepository(db, app0.capabilities), stock = new StockMovementRepository(db);
const mkItem = (name: string, cat: string, cost: number, sell: number, q: number) => tx.run(() => {
  const id = items.create({ name, categoryId: cats.listActive().find((x) => x.name === cat)!.id, purchasePrice: cost, sellPrice: sell, brand: 'Samsung', compatibleModelIds: [models.findOrCreate('A12')] });
  stock.append({ itemId: id, changeQty: q, reason: 'opening_balance', priceAtTime: cost, refType: null, refId: null, note: null });
  return id;
});
const itemA = mkItem('شاشة A12', 'شاشة', 10000, 25000, 1);       // cost 100 EGP
const itemB = mkItem('بطارية Note 8', 'بطارية', 40000, 60000, 1);  // cost 400 EGP

(async () => {
  const buy = (id: number, quantity: number, unitCost: number, extra: object = {}) => api('POST', `/inventory/items/${id}/purchase`, { quantity, unitCost, updatePurchasePrice: false, ...extra });
  const good = (r: Res) => { assert.ok(r.body.success, JSON.stringify(r.body)); return r.body; };
  const lastCap = (k: number) => db.prepare('SELECT kind, amount, note FROM capital_transactions ORDER BY id DESC LIMIT ?').all(k) as Array<{ kind: string; amount: number; note: string | null }>;

  console.log('\n[1] an empty drawer cannot pay: refused with the numbers, nothing is written');
  const rows0 = capRows(), moves0 = counts().movements;
  const e = fail(await buy(itemA, 2, 10000), 409, 'INSUFFICIENT_BALANCE');
  assert.deepEqual(e.details, { reason: 'drawer_short', shortfall: 20000, drawer: 0, profit: 0 });
  assert.match(e.message, /ناقص/);
  assert.equal(qty(itemA), 1); assert.equal(capRows(), rows0); assert.equal(counts().movements, moves0);
  t('409 with {reason, shortfall, drawer, profit}; stock and ledger untouched');

  console.log('\n[2] money from outside: only the missing part, as a visible deposit');
  good(await buy(itemA, 2, 10000, { fundFrom: 'external' }));
  assert.equal(qty(itemA), 3); assert.equal(capBal(), 0);
  const [spend, dep] = lastCap(2);
  assert.deepEqual([spend!.kind, spend!.amount, dep!.kind, dep!.amount], ['stock_purchase', -20000, 'deposit', 20000]);
  assert.match(dep!.note ?? '', /^تمويل من خارج الدرج/);
  t('deposit +200 «تمويل من خارج الدرج» then purchase −200; drawer 0');

  console.log('\n[3] a drawer that covers the spend: no funding row, even if a source is sent');
  good(await api('POST', '/treasury/capital/deposit', { amount: 50000 }));
  let before = capRows();
  good(await buy(itemA, 2, 10000));
  assert.equal(capBal(), 30000); assert.equal(capRows(), before + 1);
  before = capRows();
  good(await buy(itemA, 1, 10000, { fundFrom: 'external' }));
  assert.equal(capBal(), 20000); assert.equal(capRows(), before + 1);
  t('covered purchases add exactly one row');

  console.log('\n[4] partly short: only the difference is brought in');
  good(await buy(itemB, 1, 40000, { fundFrom: 'external' }));         // drawer 200, price 400 → deposit 200
  assert.equal(capBal(), 0);
  const [s4, d4] = lastCap(2);
  assert.deepEqual([s4!.amount, d4!.amount], [-40000, 20000]);
  t('shortfall 200 deposited, not 400');

  console.log('\n[5] from the profits: a visible transfer; the invoice is atomic');
  good(await api('POST', '/repairs', { customer: { name: 'ربح' }, laborCost: 30000, paidNow: 30000 }));   // profit +300, no parts
  assert.equal(profBal(), 30000); assert.equal(capBal(), 0);
  const sup = ok(await api('POST', '/suppliers', { name: 'مورد الدرج' }), 201).data;
  const invoice = (extra: object = {}) => api('POST', `/suppliers/${sup.id}/invoices`, { lines: [{ itemId: itemA, quantity: 1, unitCost: 20000 }], paidNow: 20000, ...extra });
  const e5 = fail(await invoice(), 409, 'INSUFFICIENT_BALANCE');
  assert.deepEqual(e5.details, { reason: 'drawer_short', shortfall: 20000, drawer: 0, profit: 30000 });
  assert.equal(ok(await api('GET', `/suppliers/${sup.id}/statement`)).data.purchases.length, 0);
  ok(await invoice({ fundFrom: 'profit' }), 201);
  assert.equal(profBal(), 10000); assert.equal(capBal(), 0);
  const [pay, tr] = lastCap(2);
  assert.deepEqual([pay!.kind, pay!.amount, tr!.kind, tr!.amount], ['supplier_payment', -20000, 'profit_transfer', 20000]);
  assert.equal(n(`SELECT COUNT(*) n FROM profit_transactions WHERE kind='transfer_to_capital' AND amount=-20000`), 1);
  t('refused without a source (nothing saved); with «profit»: profits −200, drawer +200 −200');

  console.log('\n[6] profits that do not cover it: refused, nothing half-written');
  ok(await api('POST', `/suppliers/${sup.id}/invoices`, { lines: [{ itemId: itemA, quantity: 1, unitCost: 15000 }], paidNow: 0 }), 201);   // on credit: 150
  const payRows = n('SELECT COUNT(*) n FROM supplier_payments'), capRows6 = capRows(), prof6 = profRows();
  fail(await api('POST', `/suppliers/${sup.id}/payments`, { amount: 15000, fundFrom: 'profit' }), 409, 'INSUFFICIENT_BALANCE');   // profits 100 < 150
  assert.equal(n('SELECT COUNT(*) n FROM supplier_payments'), payRows); assert.equal(capRows(), capRows6); assert.equal(profRows(), prof6); assert.equal(profBal(), 10000);
  const e6 = fail(await api('POST', `/suppliers/${sup.id}/payments`, { amount: 15000 }), 409, 'INSUFFICIENT_BALANCE');
  assert.equal(e6.details.shortfall, 15000);
  const paid = ok(await api('POST', `/suppliers/${sup.id}/payments`, { amount: 15000, fundFrom: 'external' }), 201).data;
  assert.equal(paid.outstanding, 0); assert.equal(capBal(), 0);
  t('supplier payment: refused (profit short / no source), then paid with outside money');

  console.log('\n[7] bad input');
  fail(await buy(itemA, 1, 100, { fundFrom: 'bank' }), 422, 'VALIDATION_ERROR');
  fail(await api('POST', `/suppliers/${sup.id}/payments`, { amount: 100, fundFrom: 5 }), 422, 'VALIDATION_ERROR');
  t('unknown fundFrom is rejected');

  console.log('\n[8] «ضبط الرصيد» still works for the drawer and for the profits');
  good(await api('POST', '/treasury/capital/adjust', { newBalance: 12345, note: 'جرد الدرج' }));
  assert.equal(capBal(), 12345); assert.equal(lastCap(1)[0]!.kind, 'adjustment');
  good(await api('POST', '/treasury/profits/adjust', { newBalance: 5000, note: 'جرد الأرباح' }));
  assert.equal(profBal(), 5000);
  fail(await api('POST', '/treasury/capital/adjust', { newBalance: 12345 }), 422, 'VALIDATION_ERROR');
  good(await buy(itemA, 1, 12345));                                                                    // exactly the drawer: no funding needed
  assert.equal(capBal(), 0);
  t('adjust sets the balance (drawer and profits); a purchase of exactly the drawer needs no source');

  console.log('\n[9] the books are consistent');
  assert.equal(n('SELECT COUNT(*) n FROM items i WHERE quantity != (SELECT COALESCE(SUM(change_qty),0) FROM stock_movements WHERE item_id = i.id)'), 0);
  assert.ok(errors.length === 0, JSON.stringify(errors));
  t('stock cache == movements; no server errors');

  server.close(); app0.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\nALL ${passed} GROUPS PASSED`);
})().catch((e) => { console.error('\nFAILED:', e); server.close(); process.exit(1); });
