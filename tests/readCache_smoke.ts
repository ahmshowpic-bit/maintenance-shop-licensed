// Run: npx tsx tests/readCache_smoke.ts — cached summaries == uncached recomputation after every kind of write (exact deep equality).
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'readcache-test-'));
const app0 = openDatabase({ path: path.join(tmp, 'shop.db'), key: crypto.randomBytes(32) });
migrate({ db: app0.db, dir: path.join(here, '../backend/src/migrations'), capabilities: app0.capabilities });
const db = app0.db;
const c = buildContainer({ db, capabilities: app0.capabilities });
const server = createApp({ routers: c.routers, logger: { error: () => {} } }).listen(0);
const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
async function api(method: string, url: string, body?: unknown): Promise<any> {
  const r = await fetch(root + url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return r.json();
}
// "generatedAt" is the request time stamp, not data.
const strip = (v: any): any => JSON.parse(JSON.stringify(v, (k, x) => (k === 'generatedAt' ? undefined : x)));
const URLS = ['/repairs/summary', '/customers/summary', '/suppliers/summary', '/dashboard', '/reports/forecast', '/reports/capital-facts',
  '/reports/summary?period=month', '/reports/summary?period=last7', '/reports/summary?period=today'];
let checks = 0;
async function same(label: string) {
  for (const u of URLS) {
    process.env.FM_NO_READ_CACHE = '1';
    const fresh = strip(await api('GET', u));
    delete process.env.FM_NO_READ_CACHE;
    const warm1 = strip(await api('GET', u));
    const warm2 = strip(await api('GET', u));          // second call is a cache hit
    assert.deepEqual(warm1, fresh, `${label}: ${u} (first)`);
    assert.deepEqual(warm2, fresh, `${label}: ${u} (hit)`);
    assert.equal(fresh.success, true, `${label}: ${u} failed`);
    checks++;
  }
  console.log('  ok', label);
}
const key = (r: any) => r.data.repair.id as number;

await same('empty database');
await api('POST', '/treasury/capital/deposit', { amount: 500000, note: 'x' }); await same('capital deposit');
const r1 = await api('POST', '/repairs', { customer: { name: 'أحمد', phone: '01012345678' }, deviceModel: 'A12', problem: 'p', laborCost: 20000, paidNow: 5000 });
assert.equal(r1.success, true, JSON.stringify(r1)); await same('new repair with deposit');
await api('POST', `/repairs/${key(r1)}/payments`, { amount: 15000 }); await same('customer payment (profit rows)');
await api('PATCH', `/repairs/${key(r1)}/status`, { status: 'ready' }); await same('status change');
const cu = await api('POST', '/customers', { name: 'عميل جديد', phone: '01122334455' }); await same('new customer');
await api('PATCH', `/customers/${cu.data.id}`, { name: 'اسم تاني' }); await same('customer edit');
await api('POST', '/suppliers', { name: 'مورد' }); await same('new supplier');
await api('POST', '/treasury/profits/withdraw', { amount: 1000 }).catch(() => 0); await same('profit withdraw');
await api('POST', '/treasury/capital/withdraw', { amount: 10000, note: 'y' }); await same('capital withdraw');
db.prepare(`UPDATE repairs SET labor_cost = labor_cost + 100, total = total + 100 WHERE id = ?`).run(key(r1)); await same('RAW sql write outside any route (repairs)');
db.prepare(`INSERT INTO capital_transactions (kind, amount, note) VALUES ('deposit', 777, 'raw')`).run(); await same('RAW capital row');
const t = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name IN ('app_settings','settings','license')`).all() as { name: string }[];
for (const { name } of t) { try { db.prepare(`DELETE FROM ${name} WHERE 0`).run(); } catch { /* ignore */ } }
const tx = db.transaction(() => { db.prepare(`UPDATE repairs SET problem = 'z' WHERE id = ?`).run(key(r1)); throw new Error('rollback'); });
try { tx(); } catch { /* expected */ } await same('rolled-back transaction');
console.log(`readCache_smoke: ${checks} cached-vs-uncached comparisons identical`);
server.close();
