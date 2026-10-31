// Run: npx tsx tests/quick_repairs_smoke.ts   («طياري»: walk-in jobs, discount / balance / conversion)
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
const c = buildContainer({ db, capabilities: app0.capabilities });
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
const screen = mkItem('شاشة A12', 'شاشة', 10000, 25000, 5);     // cost 100, sell 250 EGP
const battery = mkItem('بطارية Note 8', 'بطارية', 5000, 12000, 2);

(async () => {
  const QC = 'عميل طياري';
  const quick = (b: object) => api('POST', '/repairs/quick', b);

  console.log('\n[1] a part sold at its price: recorded AND delivered in one step');
  let r = ok(await quick({ itemId: screen, price: 25000, paidNow: 25000, deviceModel: 'Samsung A12', deviceType: 'شاشة' }), 201).data;
  assert.equal(r.repair.isQuick, true); assert.equal(r.repair.status, 'delivered'); assert.ok(r.repair.deliveredAt);
  assert.deepEqual([r.repair.partsTotal, r.repair.laborCost, r.repair.discount, r.repair.total, r.repair.remaining], [25000, 0, 0, 25000, 0]);
  assert.deepEqual(r.ledger, { capital: 10000, profit: 15000 }); assert.equal(qty(screen), 4);
  assert.equal(r.customer.name, QC); assert.equal(r.repair.deviceCode, 'DV-0001');
  assert.equal(r.statusHistory.length, 1); assert.equal(r.statusHistory[0].fromStatus, null); assert.equal(r.statusHistory[0].toStatus, 'delivered');
  t('flag, delivered_at, totals, ledger (capital 100 / profit 150), stock −1, default customer, one history row');

  console.log('\n[2] price below the part → the shortfall is booked as a discount (real profit)');
  r = ok(await quick({ itemId: screen, price: 20000, paidNow: 20000 }), 201).data;
  assert.deepEqual([r.repair.partsTotal, r.repair.laborCost, r.repair.discount, r.repair.total, r.repair.operationProfit], [25000, 0, 5000, 20000, 10000]);
  assert.deepEqual(r.ledger, { capital: 10000, profit: 10000 });
  t('price 200 vs part 250 → discount 50, profit 100');

  console.log('\n[3] price above the part → the excess is labor; extra discount on top');
  r = ok(await quick({ itemId: screen, price: 30000, paidNow: 30000 }), 201).data;
  assert.deepEqual([r.repair.partsTotal, r.repair.laborCost, r.repair.discount, r.repair.total], [25000, 5000, 0, 30000]);
  r = ok(await quick({ itemId: screen, price: 25000, discount: 3000, paidNow: 22000 }), 201).data;
  assert.deepEqual([r.repair.discount, r.repair.total, r.repair.remaining], [3000, 22000, 0]);
  t('price 300 → labor 50; price 250 − discount 30 → total 220');
  assert.equal(qty(screen), 1);

  console.log('\n[4] hand-work only (no part): all labor, all profit');
  const before = counts();
  r = ok(await quick({ price: 12000, paidNow: 12000, work: 'تغيير سوكت' }), 201).data;
  assert.deepEqual([r.items.length, r.repair.laborCost, r.repair.partsTotal, r.repair.problem], [0, 12000, 0, 'تغيير سوكت']);
  assert.deepEqual(r.ledger, { capital: 0, profit: 12000 }); assert.equal(counts().movements, before.movements);
  t('no stock movement, profit = price');

  console.log('\n[5] a balance needs a real customer; an out-of-stock part is refused');
  const c0 = counts();
  assert.match(fail(await quick({ itemId: battery, price: 12000, paidNow: 2000 }), 422, 'VALIDATION_ERROR').message, /ورقم/);
  assert.match(fail(await quick({ itemId: battery, price: 12000, paidNow: 2000, customer: { name: 'سمير' } }), 422, 'VALIDATION_ERROR').message, /ورقم/);
  assert.deepEqual(counts(), c0);                                                                  // nothing was created by the refused calls
  fail(await quick({ itemId: battery, price: 12000, paidNow: 13000 }), 409, 'OVERPAYMENT');
  fail(await quick({ price: 1000, discount: 2000 }), 422, 'VALIDATION_ERROR');
  fail(await quick({ price: 0 }), 422, 'VALIDATION_ERROR');
  fail(await quick({ itemId: battery, quantity: 3, price: 36000, paidNow: 36000 }), 409, 'INSUFFICIENT_STOCK');
  assert.equal(qty(battery), 2); assert.deepEqual(counts(), c0);
  t('balance without name+phone refused, overpay / bad discount / zero price / not enough stock refused, nothing half-written');

  console.log('\n[6] a balance with name + phone is a debt on the customer');
  const d = ok(await quick({ itemId: battery, price: 12000, paidNow: 2000, customer: { name: 'سمير', phone: '01099998888' } }), 201);
  assert.equal(d.data.repair.remaining, 10000); assert.equal(d.meta.warnings[0].code, 'DELIVERED_WITH_BALANCE'); assert.equal(d.meta.warnings[0].amount, 10000);
  assert.deepEqual(d.data.ledger, { capital: 2000, profit: 0 }); assert.equal(qty(battery), 1);
  const owing = ok(await api('GET', '/repairs?owing=true&quick=true')).data;
  assert.equal(owing.length, 1); assert.equal(owing[0].customer.phone, '01099998888');
  const dueId = d.data.repair.id as number;
  const paid = ok(await api('POST', `/repairs/${dueId}/payments`, { amount: 10000 }), 201).data;      // collecting later = the normal payment flow
  assert.deepEqual([paid.repair.remaining, paid.ledger], [0, { capital: 5000, profit: 7000 }]);
  t('remaining shows up as owing, collected later through the normal payments, ledger follows rule 1');

  console.log('\n[7] list filter + daily summary');
  const all = ok(await api('GET', '/repairs?quick=true&pageSize=200')).data; assert.equal(all.length, 6); assert.ok(all.every((x: any) => x.isQuick === true));
  const regular = ok(await api('POST', '/repairs', { customer: { name: 'عادي' }, deviceModel: 'X' }), 201).data;
  assert.equal(regular.repair.isQuick, false);
  assert.equal(ok(await api('GET', '/repairs?quick=true&pageSize=200')).data.length, 6);
  const s = ok(await api('GET', '/repairs/quick-summary?from=2000-01-01T00:00:00.000Z&to=2100-01-01T00:00:00.000Z')).data;
  assert.deepEqual([s.count, s.total, s.paid, s.remaining], [6, 25000 + 20000 + 30000 + 22000 + 12000 + 12000, 25000 + 20000 + 30000 + 22000 + 12000 + 12000, 0]);
  fail(await api('GET', '/repairs/quick-summary'), 422, 'VALIDATION_ERROR');
  t('?quick=true lists only quick jobs; summary = count / total / collected / remaining');

  console.log('\n[8] convert to a regular repair: nothing is deducted or charged twice');
  const stockBefore = qty(battery); const money = [capBal(), profBal(), capRows(), profRows()]; const code = d.data.repair.deviceCode;
  const cv = ok(await api('POST', `/repairs/${dueId}/convert-quick`, { problem: 'البطارية بتفصل تاني', deviceModel: 'Note 8' })).data;
  assert.equal(cv.repair.isQuick, false); assert.equal(cv.repair.status, 'in_repair'); assert.equal(cv.repair.deviceCode, code);
  assert.equal(cv.repair.problem, 'البطارية بتفصل تاني'); assert.equal(cv.repair.deviceModel, 'Note 8');
  assert.equal(qty(battery), stockBefore); assert.deepEqual([capBal(), profBal(), capRows(), profRows()], money);
  assert.equal(cv.payments.length, 2); assert.equal(cv.items.length, 1);
  assert.deepEqual(cv.statusHistory.map((h: any) => h.toStatus), ['delivered', 'in_repair']);
  assert.equal(cv.statusHistory[1].note, 'اتحولت من طياري');
  fail(await api('POST', `/repairs/${dueId}/convert-quick`, {}), 409, 'CONFLICT');                   // already regular
  fail(await api('POST', `/repairs/${regular.repair.id}/convert-quick`, {}), 409, 'CONFLICT');
  fail(await api('POST', '/repairs/9999/convert-quick', {}), 404, 'NOT_FOUND');
  assert.equal(ok(await api('GET', '/repairs?quick=true&pageSize=200')).data.length, 5);
  t('same DV code, status back to تحت الصيانة, stock / capital / profit untouched, history row, regular repairs cannot be converted');

  console.log('\n[9] ledger == target for every live repair; stock cache == movements');
  const rows = db.prepare('SELECT repair_id id, target_capital c, target_profit p FROM v_repair_financials WHERE deleted_at IS NULL').all() as Array<{ id: number; c: number; p: number }>;
  for (const x of rows) {
    assert.equal(n(`SELECT COALESCE(SUM(amount),0) n FROM capital_transactions WHERE ref_type='repair' AND ref_id=?`, x.id), x.c);
    assert.equal(n(`SELECT COALESCE(SUM(amount),0) n FROM profit_transactions WHERE ref_type='repair' AND ref_id=?`, x.id), x.p);
  }
  assert.equal(n('SELECT COUNT(*) n FROM items i WHERE quantity != (SELECT COALESCE(SUM(change_qty),0) FROM stock_movements WHERE item_id = i.id)'), 0);
  t('books are consistent');

  server.close(); app0.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\nALL ${passed} GROUPS PASSED`);
})().catch((e) => { console.error('\nFAILED:', e); server.close(); process.exit(1); });
