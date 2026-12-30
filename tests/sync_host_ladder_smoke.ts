/**
 * The sync engine's host ladder, proven: thread -> its own process -> off, and never the API's thread.
 *
 * Why this test exists: 0.5.273 showed the owner «تعذّر الاتصال بخدمة البرنامج المحلية» while the local service was
 * running perfectly. The engine used to fall back to running IN the main process when its worker thread could not start,
 * and an exchange there stops the thread that answers the window's screens. The fix moves the fallback into its own
 * process and, when that cannot start either, leaves sync off for the session and says so.
 *
 * What this asserts, in order:
 *   1. a worker thread that cannot start does not fall back to this process: the engine runs in a separate one;
 *   2. while that process is working (a real engine, a real database, a real exchange attempt), a request on the API
 *      port is still answered well under the client's timeout;
 *   3. when neither host can start, the mode is 'off' and the log says it;
 *   4. a change made while sync is off stays in the journal, unsent, for the next launch — nothing is lost.
 *
 * Run: /tmp/node_modules/.bin/tsx tests/sync_host_ladder_smoke.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSyncHost } from '../electron/syncHost';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { journalState } from '../backend/src/core/database/journalRepair';

// Paths come from this file's own location, not a machine: a hardcoded root made the suite ENOENT on the CI
// runner, so the proof of the host fix never ran in the gate it was supposed to block.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIG = path.join(ROOT, 'backend/src/migrations');
const OUT = path.join(ROOT, 'out');
const API_BUDGET_MS = 2_000;

const results: Array<{ ok: boolean; msg: string }> = [];
const check = (ok: boolean, msg: string): void => { results.push({ ok, msg }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function until(pred: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return true; await sleep(100); }
  return pred();
}

async function main(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ladder'));
  const dbPath = path.join(dir, 'shop.db');
  const key = crypto.randomBytes(32);
  const database = openDatabase({ path: dbPath, key });
  migrate({ db: database.db, dir: MIG, capabilities: database.capabilities });

  // a worker thread that cannot start, and a process host that cannot either — the two failures the ladder handles
  const brokenWorker = path.join(dir, 'broken-worker.cjs');
  fs.writeFileSync(brokenWorker, "throw new Error('this thread refuses to start');\n");
  const brokenChild = path.join(dir, 'broken-child.cjs');
  fs.writeFileSync(brokenChild, 'process.exit(3);\n');

  // a local API on a real port: this is what the window talks to
  const api = http.createServer((_req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ success: true, data: { ok: true }, meta: {} })); });
  const port = await new Promise<number>((resolve) => { api.listen(0, '127.0.0.1', () => resolve((api.address() as { port: number }).port)); });

  const logs: string[] = [];
  const host = createSyncHost({
    workerFile: brokenWorker,
    childFile: path.join(OUT, 'sync-child.cjs'),      // the real process host this branch builds
    dbPath, key,
    allowed: true,
    idToken: async () => null,
    readyTimeoutMs: 10_000,      // a real process host has to boot a whole bundle
    callTimeoutMs: 8_000,
    log: (level, message, extra) => logs.push(`${level} ${message}${extra ? ` ${JSON.stringify(extra)}` : ''}`),
    onMode: (mode, reason) => logs.push(`MODE ${mode}${reason ? ` (${reason})` : ''}`),
  });

  const climbed = await until(() => host.engineMode() === 'child', 12_000);
  check(climbed, `a thread that cannot start climbs to the process host (mode: ${host.engineMode()})`);
  check(logs.some((l) => l.includes('sync process host starting')), 'the log says the process host took over');

  // the engine in that process answers, on the real database
  const status = await host.service.status().catch((e: Error) => e);
  check(!(status instanceof Error), `the process host answered a status call${status instanceof Error ? `: ${status.message}` : ''}`);

  // …and while it works, the API keeps answering: this is the whole point of the change
  host.nudge();                                        // a real exchange attempt starts in that process
  const t = Date.now();
  const answered = await new Promise<boolean>((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/customers?limit=1', timeout: 20_000 }, (res) => { res.resume(); resolve(res.statusCode === 200); });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
  const ms = Date.now() - t;
  check(answered && ms <= API_BUDGET_MS, `the API answered in ${ms}ms while the engine ran in its own process (budget ${API_BUDGET_MS}ms)`);

  // the engine really is in another process, not this one. /proc is Linux-only and the Windows runner has none, so
  // the check is made where it can be made and said out loud where it cannot — a silent pass would be a fake proof.
  if (process.platform === 'linux' && fs.existsSync('/proc')) {
    const pids = fs.readdirSync('/proc').filter((p) => /^\d+$/.test(p));
    const ownPid = process.pid;
    const children = pids.filter((p) => {
      try { return fs.readFileSync(`/proc/${p}/stat`, 'utf8').split(') ')[1]?.split(' ')[1] === String(ownPid); } catch { return false; }
    });
    check(children.length > 0, `the engine is a child process of this one (${children.length} child process${children.length === 1 ? '' : 'es'})`);
  } else {
    console.log(`SKIP  child-process listing is Linux-only; mode '${host.engineMode()}' is the evidence on ${process.platform}`);
  }
  host.dispose();
  await sleep(300);

  // now both hosts fail: sync is off for the session, and that is said, not silent
  const offLogs: string[] = [];
  const off = createSyncHost({
    workerFile: brokenWorker, childFile: brokenChild, dbPath, key, allowed: true,
    idToken: async () => null, readyTimeoutMs: 1_200, callTimeoutMs: 3_000,
    log: (level, message, extra) => offLogs.push(`${level} ${message}${extra ? ` ${JSON.stringify(extra)}` : ''}`),
    onMode: (mode, reason) => offLogs.push(`MODE ${mode}${reason ? ` (${reason})` : ''}`),
  });
  const wentOff = await until(() => off.engineMode() === 'off', 12_000);
  check(wentOff, `neither host can start: the mode is 'off' (${off.engineMode()})`);
  check(offLogs.some((l) => l.includes('sync is off for this session')), 'the log says sync is off and that the journal keeps the changes');
  check(offLogs.some((l) => l.includes('MODE off')), 'the card is told, so it can say it');

  // nothing is lost: a write made now is in the journal, unsent, waiting for the next launch
  const before = journalState(database.db);
  database.db.prepare("INSERT INTO customers (name, phone) VALUES (?, ?)").run('عميل أثناء توقف المزامنة', '01000000000');
  const after = journalState(database.db);
  const unsentOf = (s: string): number => Number(/\((\d+) unsent/.exec(s)?.[1] ?? -1);
  check(unsentOf(after) === unsentOf(before) + 1, `the change is kept for the next launch (unsent ${unsentOf(before)} -> ${unsentOf(after)})`);
  off.dispose();

  database.close();
  api.close();
  fs.rmSync(dir, { recursive: true, force: true });
  const failed = results.filter((r) => !r.ok).length;
  console.log(failed === 0 ? '\nall checks passed' : `\n${failed} check(s) failed`);
  process.exit(failed === 0 ? 0 : 1);
}

void main();
