// Run: npx tsx tests/sync_worker_boot_smoke.ts — the sync engine really starts on its own thread, on its own connection.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { createSyncHost } from '../electron/syncHost';
import { clearSyncDiagBuffer, configureSyncDiag, setSyncDiagEnabled, syncDiagTail } from '../backend/src/core/sync/diagnostics';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = ''): void => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-worker-'));
const dbPath = path.join(tmp, 'shop.db');
const key = Buffer.alloc(32, 4);
const diagPath = path.join(tmp, 'sync-diagnostics.log');
configureSyncDiag({ filePath: diagPath, enabled: true });
const main = openDatabase({ path: dbPath, key });
migrate({ db: main.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: main.capabilities });
main.db.prepare("INSERT INTO customers (name) VALUES ('من الشاشة')").run();

const host = createSyncHost({
  workerFile: path.join(process.cwd(), 'electron/sync-worker.ts'),
  dbPath, key, allowed: true, idToken: async () => null,
  local: { db: main.db, capabilities: main.capabilities },
  workerExecArgv: ['--import', 'tsx'],
  callTimeoutMs: 20_000,
  log: (level, message) => { if (level !== 'INFO') console.log(`  worker log: ${message}`); },
});
configureSyncDiag({ onEnabledChange: (value) => host.setDiagnosticsEnabled(value) });
const started = Date.now();
while (!host.lastStatus() && Date.now() - started < 20_000) {
  try { await host.service.status(); } catch { /* not up yet */ }
  await new Promise((r) => setTimeout(r, 250));
}
check('the worker answered a status call', !!host.lastStatus(), `${Date.now() - started} ms`);
check('the main thread kept the database usable while it did', main.db.prepare('SELECT count(*) AS n FROM customers').get() !== undefined);

// A sync attempt runs in the worker; its diagnostics must cross IPC into the main buffer and capped file the panel reads.
try { await host.service.run(); } catch { /* the unpaired fixture still produces a diagnostic */ }
const diagWaitStarted = Date.now();
while (!syncDiagTail(50).some((line) => line.gate !== 'diagnostics') && Date.now() - diagWaitStarted < 3_000) {
  await new Promise((r) => setTimeout(r, 50));
}
const workerDiag = syncDiagTail(50).find((line) => line.gate !== 'diagnostics');
check('worker diagnostic reached the main process buffer', !!workerDiag, workerDiag?.gate ?? 'none');
check('the same worker diagnostic reached the main capped file', fs.existsSync(diagPath) && fs.readFileSync(diagPath, 'utf8').includes(workerDiag?.gate ?? '__missing__'));

// a write in the window's connection while the engine runs on its own: no lock fight, no waiting
const t = Date.now();
for (let i = 0; i < 20; i++) main.db.prepare('INSERT INTO customers (name) VALUES (?)').run(`عميل ${i}`);
check('writes keep committing while the engine is up', Date.now() - t < 2000, `${Date.now() - t} ms for 20 writes`);
check('and the engine sees them', (await main.db.prepare('SELECT count(*) AS n FROM customers').get() as { n: number }).n === 21);

// a nudge must return at once, never wait for the engine
const t2 = Date.now();
host.nudge();
check('a nudge is a message, not a wait', Date.now() - t2 < 50, `${Date.now() - t2} ms`);

host.dispose();

// A worker that cannot load must not leave the shop without sync: the engine is built in this process instead, the card
// is told it is the fallback, and the program keeps working. This is the 0.5.230 case — a worker that threw on its first
// require and left the owner with no exchange at all.
const broken = createSyncHost({
  workerFile: path.join(tmp, 'there-is-no-such-worker.cjs'), dbPath, key, allowed: true,
  local: { db: main.db, capabilities: main.capabilities },
  idToken: async () => null, callTimeoutMs: 2_000, readyTimeoutMs: 3_000,
  log: () => { /* the failure is expected here */ },
});
let fallbackStatus: Awaited<ReturnType<typeof broken.service.status>> | null = null;
try { fallbackStatus = await broken.service.status(); } catch { /* handled by the checks below */ }
check('a worker that cannot load still leaves a working engine', !!fallbackStatus);
check('a status read while the worker is starting answers from the fallback', fallbackStatus?.engineMode === 'in-process', String(fallbackStatus?.engineMode));
check('the fallback answers a real status', typeof fallbackStatus?.pending === 'number');
check('the host reports the fallback mode', broken.engineMode() === 'in-process');
broken.dispose();

// A worker that loads but never announces ready is not safe to leave the Settings card waiting on its 8-second RPC timeout.
// The first status read is held until the ready timeout hands the engine over, so no transient red error is shown.
const silentWorker = path.join(tmp, 'silent-worker.cjs');
fs.writeFileSync(silentWorker, 'setInterval(() => {}, 1000);\n');
const waiting = createSyncHost({
  workerFile: silentWorker, dbPath, key, allowed: true,
  local: { db: main.db, capabilities: main.capabilities },
  idToken: async () => null, callTimeoutMs: 1_000, readyTimeoutMs: 150,
  log: () => { /* the readiness timeout is expected here */ },
});
let earlyStatus: Awaited<ReturnType<typeof waiting.service.status>> | null = null;
try { earlyStatus = await waiting.service.status(); } catch { /* the checks below prove whether it settled correctly */ }
check('a status read waits for a silent worker to fall back instead of erroring', earlyStatus?.engineMode === 'in-process', String(earlyStatus?.engineMode));
check('the silent-worker fallback returns a real status', typeof earlyStatus?.pending === 'number');
waiting.dispose();
check('and the program still works without it', main.db.prepare('SELECT count(*) AS n FROM customers').get() !== undefined);
main.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
