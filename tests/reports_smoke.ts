// Run: npx tsx tests/reports_smoke.ts — dashboard & reports over real HTTP + encrypted DB.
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
import { addDays, cairoDayStart, dayKeys, resolvePeriod } from '../backend/src/modules/reports/periods';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reports-test-'));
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
const ok = (r: Res, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.body)); assert.equal(r.body.success, true); return r.body.data; };
const fail = (r: Res, status: number, code: string) => { assert.equal(r.status, status, JSON.stringify(r.body)); assert.equal(r.body.error.code, code, JSON.stringify(r.body)); };
let passed = 0; const t = (s: string) => { passed++; console.log(`  ✓ ${s}`); };

// ---------- periods (pure) ----------
{
  assert.equal(addDays('2026-10-31', 1), '2026-11-01'); assert.equal(addDays('2026-01-01', -1), '2025-12-31');
  assert.equal(cairoDayStart('2026-10-10'), '2026-10-09T21:00:00.000Z');         // UTC+3 in summer
  assert.equal(cairoDayStart('2026-01-15'), '2026-01-14T22:00:00.000Z');         // UTC+2 in winter
  const now = new Date('2026-10-10T12:00:00Z');
  assert.deepEqual(resolvePeriod('today', now), { kind: 'today', from: '2026-10-09T21:00:00.000Z', to: '2026-10-10T21:00:00.000Z', days: 1 });
  assert.equal(resolvePeriod('last7', now).days, 7);
  assert.equal(resolvePeriod('month', now).days, 31);
  assert.equal(resolvePeriod('last_month', now).days, 30);                       // September
  assert.equal(resolvePeriod('last_month', new Date('2026-01-10T12:00:00Z')).from, cairoDayStart('2025-12-01'));
  assert.equal(resolvePeriod('custom', now, { from: '2026-10-01', to: '2026-10-03' }).days, 3);
  assert.throws(() => resolvePeriod('custom', now, { from: '2026-10-03', to: '2026-10-01' }), /النهاية/);
  assert.throws(() => resolvePeriod('custom', now, { from: '2024-01-01', to: '2026-01-01' }), /أطول/);
  const p = resolvePeriod('last7', now);
  assert.deepEqual(dayKeys(p.from, p.to), ['2026-10-04', '2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09', '2026-10-10']);
  assert.equal(dayKeys(resolvePeriod('month', new Date('2026-10-10T12:00:00Z')).from, resolvePeriod('month', new Date('2026-10-10T12:00:00Z')).to).length, 31);   // DST ends inside October
}
t('periods: Cairo day boundaries (DST-safe), named periods, custom range rules, day keys');

// ---------- empty shop ----------
let d = ok(await api('GET', '/dashboard'));
assert.deepEqual(d.repairs, { inRepair: 0, ready: 0, delivered: 0, failed: 0, outstanding: 0, receivedToday: 0, deliveredToday: 0, collectedToday: 0 });
assert.deepEqual(d.treasury, { capital: 0, profit: 0, monthProfit: 0 });
assert.deepEqual([d.alerts, d.debtors, d.recent], [[], [], []]);
let s = ok(await api('GET', '/reports/summary?period=month'));
assert.equal(s.repairs.received, 0); assert.equal(s.topItems.length, 0);
t('empty database: zeros, no errors');

// ---------- a small business day ----------
const cats = ok(await api('GET', '/inventory/categories')) as Array<{ id: number }>;
const screen = ok(await api('POST', '/inventory/items', { name: 'شاشة A12', categoryId: cats[0]!.id, purchasePrice: 10000, sellPrice: 25000, minQuantity: 2, openingQuantity: 3 }), 201);
const batt = ok(await api('POST', '/inventory/items', { name: 'بطارية', categoryId: cats[0]!.id, purchasePrice: 3000, sellPrice: 8000, minQuantity: 1 }), 201);   // out of stock
ok(await api('POST', '/treasury/capital/deposit', { amount: 500000 }), 201);

// repair 1: screen ×2 (cost 20,000, charged 50,000) + labor 30,000, discount 0 → total 80,000, paid 50,000 → remaining 30,000
const r1 = ok(await api('POST', '/repairs', { customer: { name: 'أحمد' }, deviceType: 'موبايل', deviceModel: 'A12', laborCost: 30000, parts: [{ itemId: screen.id, quantity: 2 }], paidNow: 50000 }), 201);
// repair 2: labor only 10,000, fully paid, delivered
const r2 = ok(await api('POST', '/repairs', { customer: { name: 'منى' }, deviceType: 'موبايل', laborCost: 10000, paidNow: 10000 }), 201);
ok(await api('PATCH', `/repairs/${(r2.repair ?? r2).id}/status`, { status: 'delivered' }));
// supplier debt
const sup = ok(await api('POST', '/suppliers', { name: 'مورد' }), 201);
ok(await api('POST', `/suppliers/${sup.id}/invoices`, { lines: [{ itemId: batt.id, quantity: 1, unitCost: 3000 }], paidNow: 1000 }), 201);

d = ok(await api('GET', '/dashboard'));
assert.equal(d.repairs.inRepair, 1); assert.equal(d.repairs.delivered, 1);
assert.equal(d.repairs.receivedToday, 2); assert.equal(d.repairs.deliveredToday, 1); assert.equal(d.repairs.collectedToday, 60000);
assert.equal(d.repairs.outstanding, 30000);
assert.equal(d.stock.distinctItems, 2); assert.equal(d.stock.totalPieces, 2);                      // screen 3−2=1, battery 0+1=1
assert.equal(d.stock.inventoryValue, 1 * 10000 + 1 * 3000);
assert.deepEqual(d.debtors.map((x: any) => [x.name, x.outstanding]), [['أحمد', 30000]]);
assert.deepEqual(d.suppliers, { outstanding: 2000, owingCount: 1 });
assert.equal(d.recent.length, 2); assert.equal(d.recent[0].customerName, 'منى'); assert.match(d.recent[0].deviceCode, /^DV-/);
// capital 500,000 + parts cost returned (20,000) − supplier 1,000 ; profit = 60,000 − 20,000
assert.equal(d.treasury.profit, 40000); assert.equal(d.treasury.monthProfit, 40000);
assert.equal(d.treasury.capital, 500000 + 20000 - 1000);
assert.equal(d.stock.lowStock, 2); assert.equal(d.stock.outOfStock, 0);
assert.deepEqual(d.alerts.map((a: any) => [a.name, a.stockStatus]), [['بطارية', 'low'], ['شاشة A12', 'low']]);   // both 1 piece ≤ their minimum; same quantity → by name
t('dashboard numbers: counts, today, balances, debtors, supplier debt, recent, alerts');

// ---------- reports ----------
s = ok(await api('GET', '/reports/summary?period=today'));
assert.deepEqual(s.repairs, { received: 2, delivered: 1, sales: 90000, partsCost: 20000, operationProfit: 70000, collected: 60000 });
assert.deepEqual(s.treasury.profit, { earned: 40000, withdrawn: 0, transferred: 0 });
assert.deepEqual(s.treasury.capital, { deposits: 500000, withdrawals: 0, stockSpend: 1000 });
assert.equal(s.daily.length, 1); assert.deepEqual([s.daily[0].received, s.daily[0].collected, s.daily[0].profit], [2, 60000, 40000]);
assert.deepEqual(s.topItems, [{ itemId: screen.id, name: 'شاشة A12', brand: null, quantity: 2, revenue: 50000, profit: 30000 }]);
assert.deepEqual(s.debtors.map((x: any) => x.name), ['أحمد']); assert.deepEqual(s.supplierDebts.map((x: any) => [x.name, x.outstanding]), [['مورد', 2000]]);
assert.equal(s.lowStock.length, 2);
t('report for today: repairs, sales/cost/profit, collections, ledger movement, daily row, top parts, debts, low stock');

const nowKeyForDays = ok(await api('GET', '/dashboard')).month.key as string;
const month = ok(await api('GET', '/reports/summary?period=month'));
const monthDays = new Date(Date.UTC(Number(nowKeyForDays.slice(0, 4)), Number(nowKeyForDays.slice(5, 7)), 0)).getUTCDate();   // 28–31, whatever month the suite runs in
assert.equal(month.period.days, monthDays); assert.equal(month.daily.length, monthDays);
assert.equal(month.daily.reduce((n: number, x: any) => n + x.collected, 0), 60000);              // the same money, spread over the month's days
assert.equal(month.repairs.received, 2);
const prev = ok(await api('GET', '/reports/summary?period=last_month'));
assert.deepEqual([prev.repairs.received, prev.repairs.collected, prev.treasury.profit.earned], [0, 0, 0]);
assert.equal(ok(await api('GET', '/reports/summary?period=yesterday')).repairs.received, 0);
t('month totals equal the sum of its days; last month / yesterday are empty');

// a repair received 40 days ago lands in neither this month nor today; profit withdrawal shows up
const oldDate = new Date(Date.now() - 40 * 86_400_000); oldDate.setUTCHours(12, 0, 0, 0); // midday UTC = same Cairo calendar day, whatever hour the suite runs
const old = oldDate.toISOString();
ok(await api('POST', '/repairs', { customer: { name: 'قديم' }, laborCost: 5000, paidNow: 5000, receivedAt: old }), 201);
assert.equal(ok(await api('GET', '/reports/summary?period=today')).repairs.received, 2);
ok(await api('POST', '/treasury/profits/withdraw', { amount: 10000 }), 201);
assert.equal(ok(await api('GET', '/reports/summary?period=today')).treasury.profit.withdrawn, 10000);
const dayStr = old.slice(0, 10);
const custom = ok(await api('GET', `/reports/summary?period=custom&from=${dayStr}&to=${dayStr}`));
assert.equal(custom.period.days, 1); assert.equal(custom.repairs.received, 1);
t('periods filter by received date; custom range; profit withdrawal appears in the report');

fail(await api('GET', '/reports/summary?period=custom'), 422, 'VALIDATION_ERROR');
fail(await api('GET', '/reports/summary?period=custom&from=2026-02-01&to=2026-01-01'), 422, 'VALIDATION_ERROR');
fail(await api('GET', '/reports/summary?period=custom&from=2020-01-01&to=2026-01-01'), 422, 'VALIDATION_ERROR');
fail(await api('GET', '/reports/summary?period=forever'), 422, 'VALIDATION_ERROR');
fail(await api('GET', '/reports/summary?period=today&x=1'), 422, 'VALIDATION_ERROR');
t('bad periods refused');

// deleted repairs disappear from the reports
const gone = ok(await api('POST', '/repairs', { customer: { name: 'سيُحذف' }, laborCost: 7000, paidNow: 0 }), 201);
assert.equal(ok(await api('GET', '/reports/summary?period=today')).repairs.received, 3);
ok(await api('DELETE', `/repairs/${(gone.repair ?? gone).id}?restoreStock=true&reverseMoney=true`));
assert.equal(ok(await api('GET', '/reports/summary?period=today')).repairs.received, 2);
assert.equal(ok(await api('GET', '/dashboard')).debtors.length, 1);
t('deleted repairs leave the reports and the dashboard');

// month filter: this month = the default; a past month is its own (empty) page; bad / future months are refused
const nowKey = ok(await api('GET', '/dashboard')).month.key as string;
const curD = ok(await api('GET', `/dashboard?month=${nowKey}`));
assert.equal(curD.month.isCurrent, true); assert.equal(curD.repairs.inRepair, 1); assert.equal(curD.activity.received, 2); assert.equal(curD.activity.delivered, 1);
const [yy, mm] = nowKey.split('-').map(Number) as [number, number];
const pastDate = new Date(Date.UTC(yy, mm - 4, 1)); // three months back: empty on any run date (the 40-day-old repair can land in last month)
const pastKey = `${pastDate.getUTCFullYear()}-${String(pastDate.getUTCMonth() + 1).padStart(2, '0')}`;
const pastD = ok(await api('GET', `/dashboard?month=${pastKey}`));
assert.equal(pastD.month.isCurrent, false);
assert.deepEqual(pastD.repairs, { inRepair: 0, ready: 0, delivered: 0, failed: 0, outstanding: 0, receivedToday: 2, deliveredToday: 1, collectedToday: 60000 });
assert.deepEqual(pastD.activity, { received: 0, delivered: 0, collected: 0 });
assert.equal(pastD.treasury.monthProfit, 0); assert.equal(pastD.treasury.profit, curD.treasury.profit);      // the month's profit is empty, the balance is "now"
assert.deepEqual([pastD.debtors, pastD.recent], [[], []]);
const nextKey = mm === 12 ? `${yy + 1}-01` : `${yy}-${String(mm + 1).padStart(2, '0')}`;
fail(await api('GET', `/dashboard?month=${nextKey}`), 422, 'VALIDATION_ERROR');
fail(await api('GET', '/dashboard?month=2026-13'), 422, 'VALIDATION_ERROR');
fail(await api('GET', '/dashboard?month=abc'), 422, 'VALIDATION_ERROR');
t('dashboard month filter: current = default, past month is empty and read-only, future/bad refused');

// forecast endpoint: shape over a real database, validation of `months`
const fc = ok(await api('GET', '/reports/forecast'));
assert.equal(fc.current.key, nowKey); assert.equal(fc.months.at(-1).key, nowKey); assert.equal(fc.months.at(-1).isCurrent, true);
assert.equal(fc.months.at(-1).received, 2); assert.equal(fc.next.length, 3); assert.equal(fc.confidence, 'low');
assert.ok(fc.current.projected >= fc.current.profitSoFar && fc.current.profitSoFar === fc.months.at(-1).profit);
assert.ok(fc.advice.length >= 1 && fc.advice.every((a: any) => typeof a.text === 'string' && a.text.length > 0));
const fc3 = ok(await api('GET', '/reports/forecast?months=3'));
assert.ok(fc3.months.length >= 1 && fc3.months.length <= 3); assert.equal(fc3.months.at(-1).key, nowKey);   // never more months than asked
fail(await api('GET', '/reports/forecast?months=2'), 422, 'VALIDATION_ERROR');
fail(await api('GET', '/reports/forecast?months=99'), 422, 'VALIDATION_ERROR');
fail(await api('GET', '/reports/forecast?months=abc'), 422, 'VALIDATION_ERROR');
t('forecast endpoint: months, projection, advice; bad month counts refused');

server.close();
console.log(`\nreports_smoke: ALL ${passed} GROUPS PASSED`);
