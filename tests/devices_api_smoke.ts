// Run: npx tsx tests/devices_api_smoke.ts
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
import { normalizeDeviceCode } from '../backend/src/modules/devices/devices.service';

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
  console.log('\n[1] validation + error envelope');
  const e1 = fail(await api('POST', '/repairs', {}), 422, 'VALIDATION_ERROR'); assert.ok(Array.isArray(e1.details) && e1.details.length > 0); assert.match(e1.message, /[\u0600-\u06FF]/);
  fail(await api('POST', '/repairs', { customer: { name: 'x' }, foo: 1 }), 422, 'VALIDATION_ERROR');             // unknown key rejected
  fail(await api('POST', '/repairs', { customer: { name: 'x' }, laborCost: -5 }), 422, 'VALIDATION_ERROR');
  fail(await api('POST', '/repairs', { customer: { name: 'x' }, laborCost: 10.5 }), 422, 'VALIDATION_ERROR');   // no fractional piastres
  fail(await api('POST', '/repairs', { customer: { name: '  ' } }), 422, 'VALIDATION_ERROR');
  fail(await api('POST', '/repairs', undefined, '{bad json'), 400, 'VALIDATION_ERROR');
  fail(await api('GET', '/repairs/abc'), 422, 'VALIDATION_ERROR');
  fail(await api('GET', '/nothing-here'), 404, 'NOT_FOUND');
  fail(await api('GET', '/repairs/999'), 404, 'NOT_FOUND');
  assert.match(fail(await api('DELETE', '/repairs/1'), 422, 'VALIDATION_ERROR').message, /restoreStock|reverseMoney/);
  assert.equal(normalizeDeviceCode('12'), 'DV-0012'); assert.equal(normalizeDeviceCode('dv-7'), 'DV-0007'); assert.equal(normalizeDeviceCode('١٢'), 'DV-0012');
  t('bad input → 422 with Arabic message + details; bad JSON → 400; unknown route/id → 404');

  console.log('\n[2] create repair #1 (parts + labor + discount + paid now)');
  const r1 = ok(await api('POST', '/repairs', {
    customer: { name: 'أحمد علي', phone: '01012345678' }, deviceModel: 'Samsung A 12', problem: 'الشاشة مكسورة',
    parts: [{ itemId: screen, quantity: 1 }], laborCost: 5000, discount: 1000, paidNow: 4000,
  }), 201).data;
  assert.equal(r1.repair.deviceCode, 'DV-0001'); assert.equal(r1.repair.repairNumber, 1); assert.equal(r1.repair.status, 'in_repair');
  assert.deepEqual([r1.repair.partsTotal, r1.repair.total, r1.repair.paidTotal, r1.repair.remaining, r1.repair.partsCost], [25000, 29000, 4000, 25000, 10000]);
  assert.deepEqual(r1.ledger, { capital: 4000, profit: 0 }); assert.equal(qty(screen), 4);
  assert.equal(r1.items[0].priceAtTime, 25000); assert.equal(r1.items[0].costAtTime, 10000); assert.equal(r1.customer.name, 'أحمد علي');
  assert.equal(r1.statusHistory.length, 1); assert.equal(r1.payments.length, 1);
  assert.deepEqual(db.prepare(`SELECT change_qty q, reason r, price_at_time p FROM stock_movements WHERE ref_type='repair' AND ref_id=?`).all(r1.repair.id), [{ q: -1, r: 'repair_usage', p: 10000 }]);
  assert.equal(n(`SELECT COUNT(*) n FROM capital_transactions WHERE kind='repair_collection' AND amount=4000`), 1);
  const id1 = r1.repair.id as number;
  t('DV-0001, totals, stock −1, snapshot price/cost, status history, first ledger row = repair_collection');

  console.log('\n[3] customer payments follow rule 1 ("target − existing"), with the design-doc example');
  let r = ok(await api('POST', `/repairs/${id1}/payments`, { amount: 16000 }), 201).data;       // paid 200 → capital 100, profit 100
  assert.deepEqual([capBal(), profBal(), r.repair.remaining], [10000, 10000, 9000]);
  const pay2 = r.payments[1].id;
  r = ok(await api('PATCH', `/repairs/${id1}/payments/${pay2}`, { amount: 6000 })).data;          // paid 100 → capital 100, profit 0
  assert.deepEqual([capBal(), profBal(), r.repair.remaining], [10000, 0, 19000]);
  assert.equal(n(`SELECT COUNT(*) n FROM profit_transactions WHERE kind='repair_adjustment' AND amount=-10000`), 1);   // correction row, old row untouched
  const before = [capRows(), profRows()];
  const eo = fail(await api('POST', `/repairs/${id1}/payments`, { amount: 19001 }), 409, 'OVERPAYMENT'); assert.equal(eo.details.remaining, 19000);
  fail(await api('PATCH', `/repairs/${id1}/payments/${pay2}`, { amount: 30000 }), 409, 'OVERPAYMENT');
  fail(await api('POST', `/repairs/${id1}/payments`, { amount: 0 }), 422, 'VALIDATION_ERROR');
  assert.deepEqual([capRows(), profRows()], before);
  r = ok(await api('POST', `/repairs/${id1}/payments`, { amount: 19000, note: 'تسوية' }), 201).data;
  assert.deepEqual([capBal(), profBal(), r.repair.remaining], [10000, 19000, 0]);
  fail(await api('POST', `/repairs/${id1}/payments`, { amount: 1 }), 409, 'OVERPAYMENT');        // already fully paid
  const lastPay = r.payments[2].id;
  r = ok(await api('DELETE', `/repairs/${id1}/payments/${lastPay}`)).data;
  assert.deepEqual([capBal(), profBal(), r.payments.length, r.repair.remaining], [10000, 0, 2, 19000]);
  fail(await api('DELETE', `/repairs/${id1}/payments/${lastPay}`), 404, 'NOT_FOUND');
  t('add / edit / delete payment: capital + profit follow min(paid, cost); only correcting rows are appended; overpay → 409 with no side effects');

  console.log('\n[4] pricing (discount / labor / final price)');
  r = ok(await api('PATCH', `/repairs/${id1}/pricing`, { finalPrice: 27000 })).data;
  assert.deepEqual([r.repair.discount, r.repair.total, r.repair.remaining], [3000, 27000, 17000]);
  const eu = fail(await api('PATCH', `/repairs/${id1}/pricing`, { finalPrice: 5000 }), 409, 'OVERPAYMENT'); assert.equal(eu.details.paidTotal, 10000);
  assert.equal(ok(await api('GET', `/repairs/${id1}`)).data.repair.total, 27000);                // unchanged after the rejected call
  fail(await api('PATCH', `/repairs/${id1}/pricing`, { finalPrice: 40000 }), 422, 'VALIDATION_ERROR');
  fail(await api('PATCH', `/repairs/${id1}/pricing`, { discount: 1, finalPrice: 1 }), 422, 'VALIDATION_ERROR');
  fail(await api('PATCH', `/repairs/${id1}/pricing`, { discount: 99999999 }), 422, 'VALIDATION_ERROR');   // discount > parts + labor
  fail(await api('PATCH', `/repairs/${id1}/pricing`, {}), 422, 'VALIDATION_ERROR');
  r = ok(await api('PATCH', `/repairs/${id1}/pricing`, { laborCost: 8000 })).data;
  assert.deepEqual([r.repair.laborCost, r.repair.total], [8000, 30000]);
  t('finalPrice → discount; can never drop total below what was paid; invalid combos rejected');

  console.log('\n[5] status workflow (تحت الصيانة / جاهز / تم التسليم)');
  r = ok(await api('PATCH', `/repairs/${id1}/status`, { status: 'ready', note: 'تم الإصلاح' })).data;
  assert.equal(r.repair.status, 'ready'); assert.equal(r.statusHistory.length, 2); assert.equal(r.repair.deliveredAt, null);
  assert.equal(ok(await api('PATCH', `/repairs/${id1}/status`, { status: 'ready' })).data.statusHistory.length, 2);   // same status: no new history row
  const dv = ok(await api('PATCH', `/repairs/${id1}/status`, { status: 'delivered' }));
  assert.ok(dv.data.repair.deliveredAt); assert.equal(dv.data.statusHistory.length, 3);
  assert.equal(dv.meta.warnings[0].code, 'DELIVERED_WITH_BALANCE'); assert.equal(dv.meta.warnings[0].amount, 20000);
  const frozen = dv.data.repair.deliveredAt;
  r = ok(await api('PATCH', `/repairs/${id1}/status`, { status: 'in_repair' })).data;                 // owner reopens it
  assert.equal(r.repair.status, 'in_repair'); assert.equal(r.repair.deliveredAt, frozen);
  r = ok(await api('PATCH', `/repairs/${id1}/status`, { status: 'ready' })).data; assert.equal(r.statusHistory.length, 5);
  fail(await api('PATCH', `/repairs/${id1}/status`, { status: 'cancelled' }), 422, 'VALIDATION_ERROR');
  t('transitions recorded in history; delivered_at stamped once and frozen; delivered-with-balance warning');

  console.log('\n[6] stock safety + atomicity');
  const c0 = counts();
  const es = fail(await api('POST', '/repairs', { customer: { name: 'عميل جديد جداً' }, parts: [{ itemId: screen, quantity: 99 }] }), 409, 'INSUFFICIENT_STOCK');
  assert.equal(es.details.items[0].available, 4); assert.match(es.message, /4/);
  fail(await api('POST', '/repairs', { customer: { name: 'عميل جديد جداً' }, parts: [{ itemId: screen, quantity: 3 }, { itemId: screen, quantity: 3 }] }), 409, 'INSUFFICIENT_STOCK');   // same part on 2 lines: aggregate checked
  fail(await api('POST', '/repairs', { customer: { name: 'عميل جديد جداً' }, parts: [{ itemId: 99999, quantity: 1 }] }), 404, 'NOT_FOUND');
  fail(await api('POST', '/repairs', { customer: { name: 'عميل جديد جداً' }, parts: [{ itemId: screen, quantity: 1 }], laborCost: 100, paidNow: 99999999 }), 409, 'OVERPAYMENT');
  fail(await api('POST', '/repairs', { customer: { id: 424242 } }), 404, 'NOT_FOUND');
  assert.deepEqual(counts(), c0);                                                                       // nothing leaked: no repair, customer, movement, or burned DV number
  // a failure in the MIDDLE of the transaction (treasury throws after the repair, parts and stock were already written)
  const broken = createDevicesModule({ db, tx, sequences: new SequenceRepository(db), inventory: c.services.inventory, customers: c.services.customers,
    treasury: { ...c.services.treasury, postedForRepair: (id) => c.services.treasury.postedForRepair(id), balances: () => c.services.treasury.balances(),
      postRepairDelta: () => { throw new Error('boom: disk full'); } } });
  const srv2 = createApp({ routers: { '/repairs': broken.router }, logger: { error: (o) => errors.push(o) } }).listen(0);
  const rb = await fetch(`http://127.0.0.1:${(srv2.address() as AddressInfo).port}/api/repairs`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ customer: { name: 'سيُلغى' }, parts: [{ itemId: screen, quantity: 1 }], laborCost: 1000, paidNow: 1000 }) });
  const rbj: any = await rb.json(); srv2.close();
  assert.equal(rb.status, 500); assert.equal(rbj.error.code, 'INTERNAL_ERROR'); assert.ok(!JSON.stringify(rbj).includes('boom'));   // internals not leaked
  assert.deepEqual(counts(), c0); assert.equal(qty(screen), 4); assert.equal(errors.length, 1);        // fully rolled back, and the failure was logged
  t('insufficient stock / missing item / overpay → rolled back, no DV number burned; mid-transaction crash rolls back everything and returns a clean 500');

  console.log('\n[7] repair #2: customer reuse by phone, add / remove parts, price override');
  const r2 = ok(await api('POST', '/repairs', {
    customer: { name: 'اسم مختلف', phone: '0101 234 5678' }, deviceModel: 'Note 8',
    parts: [{ itemId: battery, quantity: 1, unitPrice: 11000 }], laborCost: 3000, paidNow: 5000,
  }), 201).data;
  assert.equal(r2.repair.deviceCode, 'DV-0002'); assert.equal(r2.customer.id, r1.customer.id); assert.equal(r2.customer.name, 'أحمد علي');
  assert.equal(c0.customers, counts().customers);                                                       // reused, not duplicated
  assert.deepEqual([r2.repair.partsTotal, r2.repair.total, r2.ledger.capital, r2.ledger.profit], [11000, 14000, 5000, 0]);
  const id2 = r2.repair.id as number;
  const rows0 = capRows() + profRows();
  r = ok(await api('POST', `/repairs/${id2}/parts`, { parts: [{ itemId: screen, quantity: 1 }] }), 201).data;
  assert.deepEqual([r.repair.partsTotal, r.repair.total, r.repair.partsCost, qty(screen)], [36000, 39000, 15000, 3]);
  assert.equal(capRows() + profRows(), rows0);                                                         // paid 50 ≤ cost 150: targets unchanged → no ledger rows
  r = ok(await api('POST', `/repairs/${id2}/payments`, { amount: 10000 }), 201).data;                  // paid 150 = cost 150
  assert.deepEqual(r.ledger, { capital: 15000, profit: 0 });
  const batLine = r.items.find((i: any) => i.itemId === battery).id;
  r = ok(await api('DELETE', `/repairs/${id2}/parts/${batLine}`)).data;                                // restoreStock defaults to true
  assert.deepEqual([r.repair.partsTotal, r.repair.total, r.repair.partsCost, qty(battery)], [25000, 28000, 10000, 2]);
  assert.deepEqual(r.ledger, { capital: 10000, profit: 5000 });                                        // cost fell 150→100: 50 moves capital→profit
  // the removed battery line is still listed as a tombstone, so the screen line is found by what it is, not by its position
  const scrLine = r.items.find((i: any) => i.itemId === screen && i.deletedAt === null).id;
  fail(await api('DELETE', `/repairs/${id2}/parts/${scrLine}`), 409, 'OVERPAYMENT');                  // would make total (30) < paid (150)
  assert.equal(qty(screen), 3);
  const aliveItems = ok(await api('GET', `/repairs/${id2}`)).data.items.filter((i: any) => i.deletedAt === null);
  assert.equal(aliveItems.length, 1);                                                                 // rolled back: the screen line is still there
  fail(await api('DELETE', `/repairs/${id2}/parts/987654`), 404, 'NOT_FOUND');
  ok(await api('POST', `/repairs/${id2}/parts`, { parts: [{ itemId: battery, quantity: 1 }] }), 201);
  const b2 = ok(await api('GET', `/repairs/${id2}`)).data.items.find((i: any) => i.itemId === battery).id;
  ok(await api('DELETE', `/repairs/${id2}/parts/${b2}?restoreStock=false`));
  assert.equal(qty(battery), 1);                                                                       // consumed part is NOT returned
  fail(await api('DELETE', `/repairs/${id2}/parts/${b2}?restoreStock=maybe`), 422, 'VALIDATION_ERROR');
  ok(await api('PATCH', `/repairs/${id2}`, { problem: 'بطارية لا تشحن', deviceModel: '' }));
  const info = ok(await api('GET', `/repairs/${id2}`)).data.repair; assert.equal(info.problem, 'بطارية لا تشحن'); assert.equal(info.deviceModel, null);
  fail(await api('PATCH', `/repairs/${id2}`, {}), 422, 'VALIDATION_ERROR');
  t('same phone reuses customer; add/remove parts re-sync totals + ledger; unit-price override; removal can restore or keep stock; rejected removal rolls back');

  console.log('\n[8] search + filters + pagination');
  const r3 = ok(await api('POST', '/repairs', { customer: { name: 'منى سعيد', phone: '01199999999' }, deviceModel: 'iPhone 8', laborCost: 20000 }), 201).data;
  const id3 = r3.repair.id as number;
  const list = async (qs: string) => { const b = ok(await api('GET', `/repairs${qs}`)); return { ids: b.data.map((x: any) => x.id) as number[], meta: b.meta, rows: b.data }; };
  assert.deepEqual((await list('')).ids, [id3, id2, id1]);                                              // newest first
  assert.deepEqual((await list('?q=DV-0001')).ids, [id1]);
  assert.deepEqual((await list('?q=a12')).ids, [id1]);                                                  // "Samsung A 12" found by "a12"
  assert.deepEqual((await list('?q=a-12')).ids, [id1]);
  assert.deepEqual((await list('?q=' + encodeURIComponent('أحمد'))).ids, [id2, id1]);                   // customer name
  assert.deepEqual((await list('?q=01012345678')).ids, [id2, id1]);                                      // customer phone
  assert.deepEqual((await list('?q=' + encodeURIComponent('منى'))).ids, [id3]);
  assert.deepEqual((await list('?q=' + encodeURIComponent('الشاشة'))).ids, [id1]);                      // problem text
  assert.deepEqual((await list('?q=%25')).ids, []);                                                      // "%" is literal, not a wildcard
  assert.deepEqual((await list('?q=2')).ids.includes(id2), true);
  assert.deepEqual((await list('?status=ready')).ids.sort(), [id1]);
  assert.deepEqual((await list('?status=in_repair')).ids, [id3, id2]);
  assert.deepEqual((await list(`?customerId=${r3.customer.id}`)).ids, [id3]);
  assert.deepEqual((await list('?owing=true')).ids, [id3, id2, id1]);
  assert.deepEqual((await list('?owing=false')).ids, [id3, id2, id1]);
  assert.deepEqual((await list('?from=2999-01-01T00:00:00Z')).ids, []);
  assert.deepEqual((await list('?to=2000-01-01T00:00:00Z')).ids, []);
  assert.equal((await list('?from=2000-01-01T00:00:00Z&to=2999-01-01T00:00:00Z')).ids.length, 3);
  const pg = await list('?pageSize=1&page=2'); assert.deepEqual(pg.ids, [id2]); assert.deepEqual(pg.meta, { page: 2, pageSize: 1, total: 3 });
  assert.ok((await list('')).rows[0].customer.name === 'منى سعيد' && typeof (await list('')).rows[0].remaining === 'number');
  fail(await api('GET', '/repairs?status=bogus'), 422, 'VALIDATION_ERROR'); fail(await api('GET', '/repairs?pageSize=9999'), 422, 'VALIDATION_ERROR'); fail(await api('GET', '/repairs?typo=1'), 422, 'VALIDATION_ERROR');
  assert.equal(ok(await api('GET', '/repairs/by-code/dv1')).data.repair.id, id1); assert.equal(ok(await api('GET', '/repairs/by-code/DV-0003')).data.repair.id, id3);
  fail(await api('GET', '/repairs/by-code/12345'), 404, 'NOT_FOUND');
  const sm = ok(await api('GET', '/repairs/summary')).data; assert.deepEqual(sm.byStatus, { in_repair: 2, ready: 1, delivered: 0 }); assert.equal(sm.repairsCount, 3);
  // the summary is the sum of the repairs it lists: read them rather than pinning numbers that move whenever a part is added
  const listed = await Promise.all([id1, id2, id3].map(async (id) => ok(await api('GET', `/repairs/${id}`)).data.repair));
  assert.equal(sm.totalSales, listed.reduce((sum, x) => sum + x.total, 0));
  assert.equal(sm.outstandingTotal, listed.reduce((sum, x) => sum + Math.max(x.remaining, 0), 0));
  t('text search (code / model ignoring spaces / customer name+phone / problem), status, customer, owing, dates, pagination meta, by-code, summary');

  console.log('\n[9] delete with independent options (restore_stock / reverse_money)');
  const mk = async (labor: number, paid: number, withPart = true) => ok(await api('POST', '/repairs', {
    customer: { id: r3.customer.id }, parts: withPart ? [{ itemId: screen, quantity: 1 }] : [], laborCost: labor, paidNow: paid }), 201).data.repair.id as number;
  // (a) restore stock only
  let a = await mk(20000, 12000);                                           // parts 250, cost 100, paid 120 → capital 100, profit 20
  const s0 = qty(screen), cr = [capRows(), profRows()], bal = [capBal(), profBal()];
  let d = ok(await api('DELETE', `/repairs/${a}?restoreStock=true&reverseMoney=false`));
  assert.equal(qty(screen), s0 + 1); assert.deepEqual([capRows(), profRows(), capBal(), profBal()], [...cr, ...bal]); assert.equal(d.data.reversed, null); assert.equal(d.data.restoredStock.length, 1);
  fail(await api('GET', `/repairs/${a}`), 404, 'NOT_FOUND'); fail(await api('DELETE', `/repairs/${a}?restoreStock=true&reverseMoney=true`), 404, 'NOT_FOUND');
  // (b) reverse money only
  a = await mk(20000, 12000); const s1 = qty(screen), bal1 = [capBal(), profBal()], rows1 = [capRows(), profRows()];
  d = ok(await api('DELETE', `/repairs/${a}?restoreStock=false&reverseMoney=true`));
  assert.equal(qty(screen), s1); assert.deepEqual([capBal(), profBal()], [bal1[0]! - 10000, bal1[1]! - 2000]); assert.deepEqual(d.data.reversed, { capital: -10000, profit: -2000 });
  assert.deepEqual([capRows(), profRows()], [rows1[0]! + 1, rows1[1]! + 1]);                                  // appended, nothing removed
  assert.equal(n(`SELECT COUNT(*) n FROM capital_transactions WHERE kind='repair_reversal' AND ref_id=?`, a), 1);
  assert.equal(d.meta, undefined);
  // (c) neither
  a = await mk(20000, 12000); const s2 = qty(screen), bal2 = [capBal(), profBal(), capRows(), profRows()];
  ok(await api('DELETE', `/repairs/${a}?restoreStock=false&reverseMoney=false`));
  assert.equal(qty(screen), s2); assert.deepEqual([capBal(), profBal(), capRows(), profRows()], bal2);
  // (d) both, but the owner already withdrew the profit → warning, still succeeds
  a = await mk(30000, 30000, false);
  tx.run(() => new ProfitRepository(db).append({ amount: -profBal(), kind: 'withdraw', note: 'سحب المالك' }));
  assert.equal(profBal(), 0);
  d = ok(await api('DELETE', `/repairs/${a}?restoreStock=true&reverseMoney=true`));
  assert.ok(profBal() < 0); assert.equal(d.meta.warnings[0].code, 'PROFIT_NEGATIVE');
  tx.run(() => new ProfitRepository(db).append({ amount: -profBal(), kind: 'adjustment', note: 'تسوية الاختبار' }));  // (adjustment may be + or −: restore a clean state for later checks)
  // numbers keep growing after deletions
  const nxt = ok(await api('POST', '/repairs', { customer: { id: r3.customer.id } }), 201).data.repair; assert.ok(Number(nxt.deviceCode.slice(3)) > 3 + 4);
  t('all four option combinations behave as specified; ledgers only ever grow; negative-profit warning; DV numbers never reused');

  console.log('\n[10] global invariants + encryption at rest');
  assert.deepEqual(stock.findDrift(), []);                                                              // items.quantity == ledger sum
  assert.deepEqual(db.pragma('foreign_key_check'), []);
  const bad = db.prepare(`
    SELECT f.repair_id, f.target_capital tc, f.target_profit tp,
           COALESCE((SELECT SUM(amount) FROM capital_transactions WHERE ref_type='repair' AND ref_id=f.repair_id),0) pc,
           COALESCE((SELECT SUM(amount) FROM profit_transactions  WHERE ref_type='repair' AND ref_id=f.repair_id),0) pp
    FROM v_repair_financials f WHERE f.deleted_at IS NULL AND (f.target_capital <> pc OR f.target_profit <> pp)`).all();
  assert.deepEqual(bad, []);                                                                            // every live repair: ledger == target
  assert.equal(n('SELECT COUNT(*) n FROM repairs WHERE deleted_at IS NOT NULL'), 4);                    // the four repairs deleted in [9]
  assert.equal(errors.length, 1);                                                                       // the only server error was the injected one
  server.close(); app0.close();
  assert.equal(fs.readFileSync(dbPath).includes(Buffer.from('أحمد علي')), false);                       // no plaintext on disk
  const again = openDatabase({ path: dbPath, key });
  assert.equal((again.db.prepare('SELECT COUNT(*) n FROM repairs').get() as { n: number }).n, 8); again.close();
  assert.throws(() => openDatabase({ path: dbPath, key: crypto.randomBytes(32) }), (e: any) => e.code === 'DB_KEY_INVALID');
  t('stock cache == ledger, no FK violations, ledger == target for EVERY live repair, data survives reopen, wrong key refused, nothing readable on disk');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\nALL ${passed} GROUPS PASSED`);
})().catch((e) => { console.error('\nFAILED:', e); server.close(); process.exit(1); });
