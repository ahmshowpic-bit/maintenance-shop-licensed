// Run: npx tsx tests/treasury_smoke.ts — capital & profits over real HTTP + encrypted DB.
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
import { cairoMonthRange } from '../backend/src/modules/treasury/monthRange';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'treasury-test-'));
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
const summary = async () => ok(await api('GET', '/treasury/summary')).data;
let passed = 0; const t = (s: string) => { passed++; console.log(`  ✓ ${s}`); };

// month window (Cairo): contains now, starts on the 1st, DST-safe
{
  const { from, to } = cairoMonthRange(new Date('2026-10-10T12:00:00Z'));
  assert.equal(from, '2026-09-30T21:00:00.000Z');                      // Egypt is UTC+3 in October (DST) → Oct 1st 00:00 local
  assert.equal(to, '2026-10-31T22:00:00.000Z');                        // DST ends Oct 30 → Nov 1st 00:00 local is UTC+2
  const jan = cairoMonthRange(new Date('2026-01-15T00:00:00Z'));
  assert.equal(jan.from, '2025-12-31T22:00:00.000Z');
  const dec = cairoMonthRange(new Date('2026-12-31T23:00:00Z'));       // already Jan 1st 2027 in Cairo
  assert.equal(dec.from, '2026-12-31T22:00:00.000Z'); assert.equal(dec.to, '2027-01-31T22:00:00.000Z');
}
t('Cairo month range is DST-safe and rolls over the year');

let s = await summary();
assert.deepEqual([s.capital.balance, s.profit.balance], [0, 0]);

// ---------- capital ----------
let r = ok(await api('POST', '/treasury/capital/deposit', { amount: 500000, note: 'رأس المال الأول' }), 201).data;
assert.equal(r.capital, 500000);
fail(await api('POST', '/treasury/capital/deposit', { amount: 0 }), 422, 'VALIDATION_ERROR');
fail(await api('POST', '/treasury/capital/deposit', { amount: 10.5 }), 422, 'VALIDATION_ERROR');
fail(await api('POST', '/treasury/capital/deposit', { amount: 100, kind: 'x' }), 422, 'VALIDATION_ERROR');
ok(await api('POST', '/treasury/capital/withdraw', { amount: 120000, note: 'مصاريف' }), 201);
fail(await api('POST', '/treasury/capital/withdraw', { amount: 380001 }), 409, 'INSUFFICIENT_BALANCE');
assert.equal((await summary()).capital.balance, 380000);                                  // refused withdrawal changed nothing
t('capital: deposit, withdraw, refuse overdraw, validation');

r = ok(await api('POST', '/treasury/capital/adjust', { newBalance: 400000, note: 'جرد الدرج' }), 201).data;
assert.equal(r.capital, 400000);
const adjRow = db.prepare(`SELECT kind, amount FROM capital_transactions ORDER BY id DESC LIMIT 1`).get() as any;
assert.deepEqual(adjRow, { kind: 'adjustment', amount: 20000 });
fail(await api('POST', '/treasury/capital/adjust', { newBalance: 400000 }), 422, 'VALIDATION_ERROR');
ok(await api('POST', '/treasury/capital/adjust', { newBalance: 300000 }), 201);                // downward adjustment
t('capital adjust books only the difference (± ), same value refused');

// ---------- profits (money comes from repairs, rule 1) ----------
// repair: labor 1000 EGP, no parts → whole payment is profit
ok(await api('POST', '/repairs', { customer: { name: 'عميل' }, deviceType: 'موبايل', laborCost: 100000, paidNow: 60000 }), 201);
s = await summary();
assert.equal(s.profit.balance, 60000); assert.equal(s.profit.monthEarned, 60000);
assert.equal(s.capital.balance, 300000);                                                       // no parts → capital untouched
t('repair collections land in profit (month earned)');

ok(await api('POST', '/treasury/profits/withdraw', { amount: 10000, note: 'سحب' }), 201);
fail(await api('POST', '/treasury/profits/withdraw', { amount: 50001 }), 409, 'INSUFFICIENT_BALANCE');
fail(await api('POST', '/treasury/profits/transfer', { amount: 50001 }), 409, 'INSUFFICIENT_BALANCE');
s = await summary(); assert.equal(s.profit.balance, 50000);
t('profit withdraw; withdraw/transfer above the balance refused (rule 6)');

r = ok(await api('POST', '/treasury/profits/transfer', { amount: 20000 }), 201).data;
assert.deepEqual([r.capital, r.profit], [320000, 30000]);
const pt = db.prepare(`SELECT id, amount, kind FROM profit_transactions ORDER BY id DESC LIMIT 1`).get() as any;
const ct = db.prepare(`SELECT amount, kind, ref_type, ref_id FROM capital_transactions ORDER BY id DESC LIMIT 1`).get() as any;
assert.deepEqual([pt.kind, pt.amount], ['transfer_to_capital', -20000]);
assert.deepEqual([ct.kind, ct.amount, ct.ref_type, ct.ref_id], ['profit_transfer', 20000, 'profit_transaction', pt.id]);
assert.equal((await summary()).profit.monthTransferred, 20000);
t('profit → capital: opposite rows, capital row points at the profit row');

r = ok(await api('POST', '/treasury/profits/adjust', { newBalance: 25000, note: 'تسوية' }), 201).data;
assert.equal(r.profit, 25000);
fail(await api('POST', '/treasury/profits/adjust', { newBalance: 25000 }), 422, 'VALIDATION_ERROR');
t('profit adjust');

// ---------- listing ----------
const cap = ok(await api('GET', '/treasury/capital/transactions?pageSize=3'));
assert.equal(cap.data.length, 3); assert.ok(cap.meta.total >= 5);
assert.equal(cap.data[0].balanceAfter, 320000);                                                // newest row: balance right after it
for (const row of cap.data) assert.equal(typeof row.refLabel === 'string' || row.refLabel === null, true);
const dep = ok(await api('GET', '/treasury/capital/transactions?kind=deposit')).data;
assert.equal(dep.length, 1); assert.equal(dep[0].balanceAfter, 500000);                        // filtering does not change running balances
const prof = ok(await api('GET', '/treasury/profits/transactions')).data;
const coll = prof.find((x: any) => x.kind === 'repair_collection');
assert.match(coll.refLabel, /^DV-\d{4}/);                                                      // refers to the repair code
assert.equal(prof[0].balanceAfter, 25000);
assert.equal(ok(await api('GET', '/treasury/profits/transactions?page=2&pageSize=2')).data.length, 2);
fail(await api('GET', '/treasury/capital/transactions?kind=bogus'), 422, 'VALIDATION_ERROR');
fail(await api('GET', '/treasury/profits/transactions?kind=deposit'), 422, 'VALIDATION_ERROR');   // capital-only kind
assert.equal(ok(await api('GET', `/treasury/capital/transactions?from=${encodeURIComponent('2999-01-01T00:00:00Z')}`)).data.length, 0);
t('lists: running balance, filters keep balances, repair label, paging, kind validation per ledger');

// the shop's capital is a fixed number the owner sets: nothing but the owner changes it, and it moves no money
{
  const before = await summary();
  assert.equal(before.shopCapital, null);                                                      // not set yet
  assert.deepEqual(ok(await api('PUT', '/treasury/shop-capital', { amount: 2000000 })).data, { shopCapital: 2000000 });
  let after = await summary();
  assert.equal(after.shopCapital, 2000000);
  assert.deepEqual([after.capital.balance, after.profit.balance], [before.capital.balance, before.profit.balance]);   // no ledger row, no balance moved
  ok(await api('POST', '/treasury/capital/deposit', { amount: 100 }), 201);
  assert.equal((await summary()).shopCapital, 2000000);                                         // a deposit does not touch it
  ok(await api('PUT', '/treasury/shop-capital', { amount: 1950000 }));
  assert.equal((await summary()).shopCapital, 1950000);                                         // only the owner lowers it
  fail(await api('PUT', '/treasury/shop-capital', { amount: 0 }), 422, 'VALIDATION_ERROR');
  fail(await api('PUT', '/treasury/shop-capital', { amount: -5 }), 422, 'VALIDATION_ERROR');
  fail(await api('PUT', '/treasury/shop-capital', { amount: 10.5 }), 422, 'VALIDATION_ERROR');
  fail(await api('PUT', '/treasury/shop-capital', { amount: 100, x: 1 }), 422, 'VALIDATION_ERROR');
  assert.equal((await summary()).shopCapital, 1950000);                                         // refused values changed nothing
  ok(await api('POST', '/treasury/capital/withdraw', { amount: 100 }), 201);                  // put the drawer back where it was, so the later checks stay exact
}
t('shop capital: fixed number, set by the owner only, moves no money, validated');

// ledgers stay append-only
assert.throws(() => db.prepare('DELETE FROM capital_transactions').run(), /LEDGER_IMMUTABLE/);
assert.throws(() => db.prepare('UPDATE profit_transactions SET note = 1').run(), /LEDGER_IMMUTABLE/);
t('ledgers are append-only');

// integrity: balances == sums
const sumOf = (tbl: string) => (db.prepare(`SELECT COALESCE(SUM(amount),0) n FROM ${tbl}`).get() as any).n;
s = await summary();
assert.equal(s.capital.balance, sumOf('capital_transactions')); assert.equal(s.profit.balance, sumOf('profit_transactions'));
t('balances == ledger sums');

server.close();
console.log(`\ntreasury_smoke: ALL ${passed} GROUPS PASSED`);
