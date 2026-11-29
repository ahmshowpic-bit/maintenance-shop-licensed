// Run: npx tsx tests/receive_deposit_smoke.ts
// A deposit (advance) taken at receipt while the repair has NO price yet: money rules, ledgers, and the guards that must still hold.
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
  const dep = 10000;                       // 100 EGP deposit
  const bal = () => [capBal(), profBal()];

  console.log('\n[1] deposit on a receipt with no price');
  const c0 = counts();
  const r1 = ok(await api('POST', '/repairs', { customer: { name: 'عميل العربون', phone: '01011112222' }, deviceType: 'موبايل', deviceModel: 'A12', problem: 'شاشة', status: 'in_repair', paidNow: dep }), 201).data;
  const id1 = r1.repair.id as number;
  assert.deepEqual([r1.repair.total, r1.repair.paidTotal, r1.repair.remaining, r1.repair.partsTotal, r1.repair.laborCost, r1.repair.discount], [0, dep, -dep, 0, 0, 0]);
  assert.equal(r1.payments.length, 1); assert.equal(r1.payments[0].amount, dep); assert.equal(r1.payments[0].note, 'دفعة عند الاستلام');
  assert.equal(r1.repair.status, 'in_repair'); assert.equal(r1.statusHistory.length, 1);
  assert.equal(counts().repairs, c0.repairs + 1); assert.equal(counts().customers, c0.customers + 1);
  assert.deepEqual(r1.ledger, { capital: 0, profit: dep });       // rule 1: no parts yet, so the whole deposit is "excess over cost"
  assert.deepEqual(bal(), [0, dep]);
  t('deposit accepted at total 0: one payment row, remaining −100 (advance), ledger follows rule 1, one repair + one customer');

  console.log('\n[2] receipt WITHOUT deposit is unchanged');
  const r2 = ok(await api('POST', '/repairs', { customer: { name: 'بدون عربون' }, deviceType: 'موبايل', status: 'in_repair' }), 201).data;
  assert.deepEqual([r2.repair.total, r2.repair.paidTotal, r2.repair.remaining], [0, 0, 0]); assert.equal(r2.payments.length, 0);
  assert.deepEqual(bal(), [0, dep]);
  t('no deposit: no payment, no ledger row');

  console.log('\n[3] real overpayment on a PRICED repair is still rejected');
  const cc = counts(); const rows = capRows() + profRows();
  fail(await api('POST', '/repairs', { customer: { name: 'x1' }, laborCost: 5000, paidNow: 5001 }), 409, 'OVERPAYMENT');
  fail(await api('POST', '/repairs', { customer: { name: 'x2' }, parts: [{ itemId: screen, quantity: 1 }], paidNow: 25001 }), 409, 'OVERPAYMENT');
  fail(await api('POST', '/repairs', { customer: { name: 'x3' }, laborCost: 5000, discount: 1000, paidNow: 4001 }), 409, 'OVERPAYMENT');
  assert.deepEqual(counts(), cc); assert.equal(capRows() + profRows(), rows); assert.equal(qty(screen), 5);
  const full = ok(await api('POST', '/repairs', { customer: { name: 'مسعّر' }, laborCost: 5000, paidNow: 5000 }), 201).data;      // exactly paid is fine
  assert.equal(full.repair.remaining, 0);
  const partial = ok(await api('POST', '/repairs', { customer: { name: 'مدين', phone: '01033334444' }, laborCost: 5000, paidNow: 2000 }), 201).data;
  assert.deepEqual([partial.repair.total, partial.repair.paidTotal, partial.repair.remaining], [5000, 2000, 3000]);   // existing repairs: semantics unchanged
  t('labor / parts / discount repairs: paid > total → 409 OVERPAYMENT with nothing leaked; paid == total and partial payments unchanged');

  console.log('\n[4] pricing an advance repair later (rule 1 re-split)');
  const before4 = bal();
  let r = ok(await api('POST', `/repairs/${id1}/parts`, { parts: [{ itemId: screen, quantity: 1 }] }), 201).data;           // sell 250, cost 100
  assert.deepEqual([r.repair.total, r.repair.paidTotal, r.repair.remaining], [25000, dep, 15000]);
  assert.deepEqual([capBal() - before4[0], profBal() - before4[1]], [10000, -10000]);                                          // cost 100 returned first: profit → capital
  assert.equal(qty(screen), 4);
  t('adding a part moves the deposit from profit to capital (cost first), stock −1, remaining 150');

  console.log('\n[5] guards that stay strict on a priced repair');
  const idp = ok(await api('POST', '/repairs', { customer: { name: 'للتسعير' }, paidNow: dep }), 201).data.repair.id as number;
  fail(await api('PATCH', `/repairs/${idp}/pricing`, { laborCost: 5000 }), 409, 'OVERPAYMENT');                               // price below the deposit
  r = ok(await api('PATCH', `/repairs/${idp}/pricing`, { laborCost: dep })).data;
  assert.deepEqual([r.repair.total, r.repair.remaining], [dep, 0]);
  fail(await api('PATCH', `/repairs/${idp}/pricing`, { laborCost: 0 }), 409, 'OVERPAYMENT');                                  // price back to 0 on a paid, priced repair
  fail(await api('PATCH', `/repairs/${idp}/pricing`, { finalPrice: 5000 }), 409, 'OVERPAYMENT');
  fail(await api('POST', `/repairs/${idp}/payments`, { amount: 1 }), 409, 'OVERPAYMENT');                                     // priced and fully paid
  fail(await api('PATCH', `/repairs/${idp}/payments/${r.payments[0].id}`, { amount: dep + 1 }), 409, 'OVERPAYMENT');
  t('priced repair: price below paid / price → 0 / extra payment / bigger payment are all still 409');
  const idq = ok(await api('POST', '/repairs', { customer: { name: 'جزء' }, paidNow: dep }), 201).data.repair.id as number;
  r = ok(await api('POST', `/repairs/${idq}/parts`, { parts: [{ itemId: screen, quantity: 1 }] }), 201).data;
  const line = r.items[0].id; const stockBefore = qty(screen);
  fail(await api('DELETE', `/repairs/${idq}/parts/${line}`), 409, 'OVERPAYMENT');                                             // total would fall back under the deposit
  assert.equal(qty(screen), stockBefore); assert.equal(ok(await api('GET', `/repairs/${idq}`)).data.items.length, 1);         // rolled back
  t('removing the only part from a repair holding a deposit is refused and rolled back');

  console.log('\n[6] deposit payments while the repair has no price');
  const ida = ok(await api('POST', '/repairs', { customer: { name: 'تعديل العربون' }, paidNow: dep }), 201).data.repair.id as number;
  const b6 = bal();
  r = ok(await api('PATCH', `/repairs/${ida}/payments/${ok(await api('GET', `/repairs/${ida}`)).data.payments[0].id}`, { amount: 30000 })).data;     // typed 300 instead of 100: fix
  assert.equal(r.repair.paidTotal, 30000);
  r = ok(await api('PATCH', `/repairs/${ida}/payments/${r.payments[0].id}`, { amount: 5000 })).data;
  assert.deepEqual([r.repair.paidTotal, r.repair.remaining, r.repair.total], [5000, -5000, 0]);
  assert.deepEqual([capBal() - b6[0], profBal() - b6[1]], [0, -5000]);                                                   // deposit 100 → 50: profit 50 less
  r = ok(await api('POST', `/repairs/${ida}/payments`, { amount: 2000 }), 201).data;                                          // server allows an extra advance while unpriced
  assert.equal(r.repair.paidTotal, 7000);
  t('while unpriced: a deposit can be corrected up/down and added to; ledger follows');

  console.log('\n[7] cancel the deposit (payment delete) and delete the repair');
  const b7 = bal();
  r = ok(await api('DELETE', `/repairs/${ida}/payments/${r.payments[0].id}`)).data;
  r = ok(await api('DELETE', `/repairs/${ida}/payments/${r.payments[0].id}`)).data;
  assert.deepEqual([r.repair.paidTotal, r.repair.remaining], [0, 0]);
  assert.deepEqual(bal(), [b7[0], b7[1] - 7000]);                                                                         // all deposit profit taken back
  const idd = ok(await api('POST', '/repairs', { customer: { name: 'حذف' }, paidNow: dep }), 201).data.repair.id as number;
  const b7b = bal();
  const del = ok(await api('DELETE', `/repairs/${idd}?restoreStock=true&reverseMoney=true`)).data;
  assert.deepEqual(del.reversed, { capital: 0, profit: -dep });
  assert.deepEqual(bal(), [b7b[0], b7b[1] - dep]);
  fail(await api('GET', `/repairs/${idd}`), 404, 'NOT_FOUND');
  const ide = ok(await api('POST', '/repairs', { customer: { name: 'حذف بدون عكس' }, paidNow: dep }), 201).data.repair.id as number;
  const b7c = bal();
  ok(await api('DELETE', `/repairs/${ide}?restoreStock=true&reverseMoney=false`));
  assert.deepEqual(bal(), b7c);                                                                                               // money stays as it is (existing option)
  t('payment cancel and repair delete (with / without money reversal) return the ledgers exactly');

  console.log('\n[8] reports and balances: an advance never hides what others owe');
  ok(await api('POST', '/repairs', { customer: { name: 'عربون قائم', phone: '01055556666' }, paidNow: dep }), 201);      // one advance stays open
  const sm = ok(await api('GET', '/repairs/summary')).data;
  const owing = (db.prepare(`SELECT COALESCE(SUM(MAX(remaining,0)),0) n FROM v_repair_financials WHERE deleted_at IS NULL`).get() as { n: number }).n;
  assert.equal(sm.outstandingTotal, owing); assert.equal(owing, 33000);                                                       // 150 + 150 + 30 owed; the open advance (−100) does not reduce it
  assert.ok(owing > 0);
  const neg = (db.prepare(`SELECT COUNT(*) n FROM v_repair_financials WHERE deleted_at IS NULL AND remaining < 0`).get() as { n: number }).n;
  assert.ok(neg >= 1);
  const cust = ok(await api('GET', '/customers?pageSize=50')).data;
  const rowsC = (cust.rows ?? cust) as Array<{ name: string; remaining: number }>;
  assert.equal(rowsC.find((x) => x.name === 'عميل العربون')!.remaining, 15000);                                               // priced later: owes 150
  assert.equal(rowsC.find((x) => x.name === 'جزء')!.remaining, 15000);
  assert.equal(rowsC.find((x) => x.name === 'مدين')!.remaining, 3000);
  t('summary outstanding ignores negative remaining; customer balances unchanged');

  console.log('\n[9] integrity');
  assert.equal(n(`SELECT COUNT(*) n FROM repairs r WHERE r.deleted_at IS NULL AND r.total != r.parts_total + r.labor_cost - r.discount`), 0);
  const live = db.prepare(`SELECT repair_id, target_capital, target_profit FROM v_repair_financials WHERE deleted_at IS NULL`).all() as Array<{ repair_id: number; target_capital: number; target_profit: number }>;
  for (const x of live) {
    const p = c.services.treasury.postedForRepair(x.repair_id);
    assert.deepEqual([p.capital, p.profit], [x.target_capital, x.target_profit], `ledger != target for repair ${x.repair_id}`);
  }
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(errors.length, 0);
  t('ledger == rule-1 target for EVERY live repair (including advances), totals consistent, no server errors');

  server.close(); app0.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\nALL ${passed} GROUPS PASSED`);
})().catch((e) => { console.error('\nFAILED:', e); server.close(); process.exit(1); });
