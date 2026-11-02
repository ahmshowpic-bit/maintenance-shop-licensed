// Run: npx tsx tests/customer_pin_smoke.ts   (تثبيت: at most 3 pinned customers, pinned first in the list)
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
const itemA = mkItem('شاشة A12', 'شاشة', 10000, 25000, 1);       // cost 100 EGP
const itemB = mkItem('بطارية Note 8', 'بطارية', 40000, 60000, 1);  // cost 400 EGP

(async () => {
  const mk = async (name: string, phone: string) => ok(await api('POST', '/customers', { name, phone }), 201).data.id as number;
  const pin = (id: number, pinned: boolean) => api('POST', `/customers/${id}/pin`, { pinned });
  const names = async (q = '') => (ok(await api('GET', `/customers?pageSize=50${q}`)).data as Array<{ name: string; pinnedAt: string | null }>);
  const a = await mk('أحمد', '01000000001'), b = await mk('بسمة', '01000000002'), cc = await mk('جمال', '01000000003'), d = await mk('دينا', '01000000004'), e = await mk('إيمان', '01000000005');

  console.log('\n[1] nobody is pinned at first; the list is alphabetical');
  let rows = await names();
  assert.ok(rows.every((r) => r.pinnedAt === null));
  assert.deepEqual(rows.map((r) => r.name), ['أحمد', 'إيمان', 'بسمة', 'جمال', 'دينا']);      // SQLite orders by code point: أ < إ < ب < ج < د
  t('pinnedAt is null for everyone');

  console.log('\n[2] pin up to three: pinned first, the latest pinned on top');
  const first = ok(await pin(d, true)).data;
  assert.ok(first.pinnedAt);
  await new Promise((r) => setTimeout(r, 5));
  ok(await pin(b, true)); await new Promise((r) => setTimeout(r, 5)); ok(await pin(e, true));
  rows = await names();
  assert.deepEqual(rows.slice(0, 3).map((r) => r.name), ['إيمان', 'بسمة', 'دينا']);
  assert.ok(rows.slice(0, 3).every((r) => r.pinnedAt !== null)); assert.ok(rows.slice(3).every((r) => r.pinnedAt === null));
  t('order = pinned (newest first), then the rest by name');

  console.log('\n[3] a fourth is refused; pinning twice is harmless; unpin makes room');
  const err = fail(await pin(a, true), 409, 'CONFLICT');
  assert.deepEqual(err.details, { max: 3 }); assert.match(err.message, /3/);
  const again = ok(await pin(d, true)).data;
  assert.equal(again.pinnedAt, first.pinnedAt);                          // keeps its place
  assert.equal(ok(await pin(b, false)).data.pinnedAt, null);
  ok(await pin(a, true));
  assert.deepEqual((await names()).slice(0, 3).map((r) => r.name), ['أحمد', 'إيمان', 'دينا']);
  t('limit 3 enforced in the server; re-pin keeps the date; unpin frees a slot');

  console.log('\n[4] search keeps pinned matches first; a deleted pinned customer frees a slot');
  assert.deepEqual((await names('&q=0100000000')).slice(0, 3).map((r) => r.name), ['أحمد', 'إيمان', 'دينا']);
  assert.deepEqual((await names('&q=بسمة')).map((r) => r.name), ['بسمة']);
  ok(await api('DELETE', `/customers/${a}`));
  ok(await pin(cc, true));
  assert.equal((await names()).filter((r) => r.pinnedAt).length, 3);
  t('deleted customers do not count');

  console.log('\n[5] bad input');
  fail(await pin(99999, true), 404, 'NOT_FOUND');
  fail(await api('POST', `/customers/${b}/pin`, { pinned: 'yes' }), 422, 'VALIDATION_ERROR');
  fail(await api('POST', `/customers/${b}/pin`, {}), 422, 'VALIDATION_ERROR');
  assert.ok(errors.length === 0, JSON.stringify(errors));
  t('unknown customer / non-boolean refused');

  server.close(); app0.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\nALL ${passed} GROUPS PASSED`);
})().catch((e) => { console.error('\nFAILED:', e); server.close(); process.exit(1); });
