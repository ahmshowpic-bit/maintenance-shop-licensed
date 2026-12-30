/**
 * Startup readiness: can background sync work stop the local API from answering?
 *
 * The red toast the owner saw («تعذّر الاتصال بخدمة البرنامج المحلية. أعد تشغيل البرنامج.») is
 * frontend/src/api/client.ts's fallback for any call that failed without the server's JSON
 * envelope, including the client's own 20s timeout. electron/syncHost.ts can run the sync
 * engine in the MAIN process (when its worker does not report ready), and the engine's work
 * is synchronous database and hashing work on the same thread that serves the API.
 *
 * This test asks the question directly, against the real app:
 *   1. boot the real backend exactly as dev-server does (encrypted SQLite, migrations, every router),
 *   2. spawn a second process that behaves like the renderer: one GET, the same 20s timeout,
 *      and the same mapping to the toast string when it fails,
 *   3. occupy the main thread with the exchange's own work (reading whole tables and hashing
 *      them with the real digest function) for several seconds,
 *   4. assert the renderer's request was still answered within 2 seconds.
 *
 * It asserts the behaviour we WANT. On today's code it is expected to fail: that failure is
 * the evidence that background sync work can make the program look disconnected. Run:
 *   /tmp/node_modules/.bin/tsx tests/startup_readiness_smoke.ts
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../backend/src/app';
import { buildContainer } from '../backend/src/container';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { sessionTokenGuard } from '../backend/src/core/middleware/auth';
import { digestCanonical } from '../backend/src/core/sync/canonical';

const MIG = '/workspace/build/pc/backend/src/migrations';
const CLIENT = '/workspace/build/pc/frontend/src/api/client.ts';
const TOAST = 'تعذّر الاتصال بخدمة البرنامج المحلية. أعد تشغيل البرنامج.';
const BURN_MS = Number(process.env.BURN_MS ?? 6_000);   // how long the background work occupies the main thread (BURN_MS=25000 shows the timeout path)
const ANSWER_BUDGET_MS = 2_000; // what the renderer must still get

function log(ok: boolean, msg: string): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`);
}

async function main(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'readiness'));
  const dbPath = path.join(dir, 'shop.db');
  const key = crypto.randomBytes(32);
  const database = openDatabase({ path: dbPath, key });
  migrate({ db: database.db, dir: MIG, capabilities: database.capabilities });
  const c = buildContainer({ db: database.db, capabilities: database.capabilities, backup: { dbPath, dir: path.join(dir, 'backups'), key } });

  // a shop-sized amount of real rows for the hashing to chew on
  const fill = database.db.prepare('INSERT INTO customers (name, phone) VALUES (?, ?)');
  database.db.transaction(() => { for (let i = 0; i < 40_000; i += 1) fill.run(`عميل ${i}`, `0100000${i}`); })();

  const token = crypto.randomBytes(32).toString('hex');
  const app = createApp({ routers: c.routers, corsOrigins: ['http://127.0.0.1'], guards: [sessionTokenGuard(token)], logger: { error: () => undefined } });
  const port = await new Promise<number>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve((s.address() as { port: number }).port));
  });

  // the renderer's side, in its own process: one request, 20s timeout, the toast on failure
  const childFile = path.join(dir, 'renderer.mjs');
  fs.writeFileSync(childFile, `
const port = process.argv[2], token = process.argv[3];
const TOAST = ${JSON.stringify(TOAST)};
await new Promise((r) => setTimeout(r, 900));            // the window's first paint, then its first query
const t = Date.now();
const ac = new AbortController();
const timer = setTimeout(() => ac.abort(), 20000);        // client.ts: axios timeout: 20_000
let out;
try {
  const res = await fetch('http://127.0.0.1:' + port + '/api/customers?limit=1', { headers: { Authorization: 'Bearer ' + token }, signal: ac.signal });
  const body = await res.json().catch(() => null);
  out = body && body.success !== undefined
    ? { kind: 'answered', status: res.status, ms: Date.now() - t }
    : { kind: 'network-error', ms: Date.now() - t, toast: TOAST };
} catch (e) {
  out = { kind: 'network-error', ms: Date.now() - t, toast: TOAST, error: String(e && e.message) };
}
clearTimeout(timer);
console.log(JSON.stringify(out));
`);

  const child = spawn(process.execPath, [childFile, String(port), token], { stdio: ['ignore', 'pipe', 'inherit'] });
  const childOut = new Promise<string>((resolve) => { let b = ''; child.stdout.on('data', (d) => { b += d; }); child.on('close', () => resolve(b.trim())); });

  // the exchange's own work, on this thread, while the renderer's request is in flight
  await new Promise((r) => setTimeout(r, 700));
  const started = Date.now();
  let passes = 0;
  while (Date.now() - started < BURN_MS) {
    for (const t of ['customers', 'repairs', 'items', 'repair_payments', 'stock_movements', 'sync_uid']) {
      try { digestCanonical(database.db.prepare(`SELECT * FROM ${t}`).all() as never); } catch { /* table may be empty */ }
    }
    passes += 1;
  }
  const burnedMs = Date.now() - started;

  const result = JSON.parse((await childOut) || '{}') as { kind?: string; ms?: number; toast?: string };
  const answered = result.kind === 'answered';
  log(burnedMs >= BURN_MS, `background work occupied the main thread for ${burnedMs}ms (${passes} passes over the tables)`);
  log(fs.readFileSync(CLIENT, 'utf8').includes(TOAST), 'the toast string in this test is the one client.ts builds');
  log(answered && (result.ms ?? Infinity) <= ANSWER_BUDGET_MS,
    `the renderer's request was answered in ${result.ms}ms while that work ran (budget ${ANSWER_BUDGET_MS}ms)`);
  if (!answered) console.log(`      the renderer got no answer and would show: ${result.toast ?? '(nothing)'}`);

  database.close();
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(answered && (result.ms ?? Infinity) <= ANSWER_BUDGET_MS ? 0 : 1);
}

void main();
