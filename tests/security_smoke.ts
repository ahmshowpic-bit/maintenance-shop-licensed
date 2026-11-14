// Run: npx tsx tests/security_smoke.ts   — token guard + CORS allow-list, on the real Express app and a real encrypted DB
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
import { sessionTokenGuard } from '../backend/src/core/middleware/auth';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-sec-'));
const d = openDatabase({ path: path.join(tmp, 'shop.db'), key: crypto.randomBytes(32) });
migrate({ db: d.db, dir: path.join(path.dirname(fileURLToPath(import.meta.url)), '../backend/src/migrations'), capabilities: d.capabilities });
const c = buildContainer({ db: d.db, capabilities: d.capabilities });
const TOKEN = 'unit-test-token-0123456789abcdef';
const UI = 'http://localhost:5173';
const server = createApp({ routers: c.routers, corsOrigins: [UI], guards: [sessionTokenGuard(TOKEN)] }).listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
const call = (url: string, init: RequestInit = {}) => fetch(base + url, init);
const auth = { authorization: `Bearer ${TOKEN}` };

(async () => {
  let r = await call('/repairs'); assert.equal(r.status, 401); assert.equal(((await r.json()) as any).error.code, 'UNAUTHORIZED');
  assert.equal((await call('/repairs', { headers: { authorization: 'Bearer wrong' } })).status, 401);
  assert.equal((await call('/repairs', { headers: { authorization: TOKEN } })).status, 401);                       // scheme required
  assert.equal((await call('/repairs', { headers: auth })).status, 200);                                            // no Origin (non-browser) + token
  r = await call('/repairs', { headers: { ...auth, origin: UI } });
  assert.equal(r.status, 200); assert.equal(r.headers.get('access-control-allow-origin'), UI); assert.equal(r.headers.get('vary'), 'Origin');
  r = await call('/repairs', { headers: { ...auth, origin: 'http://evil.example' } });                              // right token, wrong website
  assert.equal(r.status, 403); assert.equal(r.headers.get('access-control-allow-origin'), null);
  r = await call('/repairs', { method: 'OPTIONS', headers: { origin: UI, 'access-control-request-method': 'DELETE' } }); // preflight carries no token
  assert.equal(r.status, 204); assert.match(r.headers.get('access-control-allow-methods') ?? '', /DELETE/); assert.match(r.headers.get('access-control-allow-headers') ?? '', /Authorization/i); assert.match(r.headers.get('access-control-allow-headers') ?? '', /x-actor/i);
  assert.equal((await call('/repairs', { method: 'OPTIONS', headers: { origin: 'http://evil.example' } })).status, 403);
  r = await call('/inventory/items/search?q=%25', { headers: auth }); assert.equal(r.status, 200);
  assert.throws(() => sessionTokenGuard('short'), /16/);
  server.close(); d.close(); fs.rmSync(tmp, { recursive: true, force: true });
  console.log('security_smoke: ALL OK');
})().catch((e) => { console.error(e); server.close(); process.exit(1); });
