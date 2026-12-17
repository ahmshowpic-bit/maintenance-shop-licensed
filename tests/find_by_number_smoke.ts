// Run: npx tsx tests/find_by_number_smoke.ts   (the number on the sticker: "25" finds DV-0025; search puts it first)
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

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-test-'));
const dbPath = path.join(tmp, 'shop.db');
const key = crypto.randomBytes(32);

const app0 = openDatabase({ path: dbPath, key });
migrate({ db: app0.db, dir: path.join(here, '../backend/src/migrations'), capabilities: app0.capabilities });
const db = app0.db;
const c = buildContainer({ db, capabilities: app0.capabilities });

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
let passed = 0; const t = (name: string) => { passed++; console.log(`  ✓ ${name}`); };

(async () => {
  const mk = async (name: string, model = 'A12') => ok(await api('POST', '/repairs', { customer: { name }, deviceModel: model, problem: 'شاشة', laborCost: 5000 }), 201).data.repair;
  const jump = (value: number) => db.prepare(`UPDATE sequences SET value = ? WHERE name IN ('repair_number','device_code')`).run(value);

  console.log('\n[1] 30 repairs, then the counters jump so DV-0125 and DV-0250 exist too (they CONTAIN "25")');
  const made: Record<string, any> = {};
  for (let i = 1; i <= 30; i++) { const r = await mk(`عميل ${i === 25 ? 'خمسة وعشرين' : 'تجريبي'}`); made[r.deviceCode] = r; }
  assert.equal(made['DV-0025'].repairNumber, 25);
  jump(124); const r125 = await mk('عميل مئة'); assert.equal(r125.deviceCode, 'DV-0125');
  jump(249); const r250 = await mk('عميل مئتين'); assert.equal(r250.deviceCode, 'DV-0250');
  t('DV-0025, DV-0125, DV-0250 exist');

  console.log('\n[2] the sticker number finds the device: "25", "dv25", "DV-0025", Arabic digits, spaces');
  for (const code of ['25', 'dv25', 'DV-0025', '%D9%A2%D9%A5', '%2025%20', 'dv%2025']) {
    const r = ok(await api('GET', `/repairs/by-code/${code}`)).data;
    assert.equal(r.repair.deviceCode, 'DV-0025', code); assert.equal(r.repair.id, made['DV-0025'].id, code);
  }
  assert.equal(ok(await api('GET', '/repairs/by-code/125')).data.repair.deviceCode, 'DV-0125');
  t('every spelling of the number resolves to the same repair; 125 is not confused with 25');

  console.log('\n[3] list: a query that is just a number puts that device FIRST, the rest still follow');
  // A bare number is a search: every code containing it, exact first. A typed code («dv25», «DV-0025») names ONE device, so the
  // list returns that device and nothing else — the same reading /by-code gives it.
  for (const q of ['25', encodeURIComponent('٢٥')]) {
    const rows = ok(await api('GET', `/repairs?q=${q}&pageSize=50`)).data;
    assert.deepEqual(rows.map((x: any) => x.deviceCode), ['DV-0025', 'DV-0250', 'DV-0125'], q);   // exact first, then newest first
  }
  for (const q of ['dv25', 'DV-0025', 'dv%2025']) {
    const rows = ok(await api('GET', `/repairs?q=${q}&pageSize=50`)).data;
    assert.deepEqual(rows.map((x: any) => x.deviceCode), ['DV-0025'], q);
  }
  assert.equal(ok(await api('GET', '/repairs?q=dv-0125')).data[0].deviceCode, 'DV-0125');
  assert.equal(ok(await api('GET', '/repairs?q=25')).meta.total, 3);
  assert.equal(ok(await api('GET', '/repairs?q=%D8%AE%D9%85%D8%B3%D8%A9')).data.length, 1);          // text search untouched ("خمسة")
  t('"25" / "٢٥" / "dv25" → DV-0025 first, then DV-0250, DV-0125; total unchanged; text search untouched');

  console.log('\n[4] not found vs deleted: the message says which');
  assert.match(fail(await api('GET', '/repairs/by-code/9999'), 404, 'NOT_FOUND').message, /مفيش جهاز بالرقم DV-9999/);
  ok(await api('DELETE', `/repairs/${made['DV-0025'].id}?restoreStock=false&reverseMoney=false`));
  assert.match(fail(await api('GET', '/repairs/by-code/25'), 404, 'NOT_FOUND').message, /اتحذفت/);
  assert.deepEqual(ok(await api('GET', '/repairs?q=25')).data.map((x: any) => x.deviceCode), ['DV-0250', 'DV-0125']);
  t('unknown number → "مفيش جهاز"; deleted → "اتحذفت"; a deleted device leaves the list');

  console.log('\n[5] repair_number and device_code are allocated together, so they always match');
  assert.equal(n(`SELECT COUNT(*) n FROM repairs WHERE device_code != 'DV-' || substr('0000' || repair_number, -4)`), 0);
  t('no repair has a repair_number different from its DV number');

  server.close(); app0.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\nALL ${passed} GROUPS PASSED`);
})().catch((e) => { console.error('\nFAILED:', e); server.close(); process.exit(1); });
