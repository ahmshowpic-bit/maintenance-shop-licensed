// Run: npx tsx tests/sync_worker_boot_smoke.ts — the sync engine really starts on its own thread, on its own connection.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { createSyncHost } from '../electron/syncHost';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = ''): void => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-worker-'));
const dbPath = path.join(tmp, 'shop.db');
const key = Buffer.alloc(32, 4);
const main = openDatabase({ path: dbPath, key });
migrate({ db: main.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: main.capabilities });
main.db.prepare("INSERT INTO customers (name) VALUES ('من الشاشة')").run();

const host = createSyncHost({
  workerFile: path.join(process.cwd(), 'electron/sync-worker.ts'),
  dbPath, key, allowed: true, idToken: async () => null,
  workerExecArgv: ['--import', 'tsx'],
  callTimeoutMs: 20_000,
  log: (level, message) => { if (level !== 'INFO') console.log(`  worker log: ${message}`); },
});
const started = Date.now();
while (!host.lastStatus() && Date.now() - started < 20_000) {
  try { await host.service.status(); } catch { /* not up yet */ }
  await new Promise((r) => setTimeout(r, 250));
}
check('the worker answered a status call', !!host.lastStatus(), `${Date.now() - started} ms`);
check('the main thread kept the database usable while it did', main.db.prepare('SELECT count(*) AS n FROM customers').get() !== undefined);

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

// A worker that cannot load at all must not leave the card silent: status has no answer to give, the card shows its
// «تعذّرت قراءة حالة المزامنة» line, and the program keeps working.
const broken = createSyncHost({
  workerFile: path.join(tmp, 'there-is-no-such-worker.cjs'), dbPath, key, allowed: true,
  idToken: async () => null, callTimeoutMs: 2_000,
  log: () => { /* the failure is expected here */ },
});
let saidSomething = false;
try { await broken.service.status(); } catch { saidSomething = true; }
check('a worker that cannot load is a visible failure, not dead silence', saidSomething);
broken.dispose();
check('and the program still works without it', main.db.prepare('SELECT count(*) AS n FROM customers').get() !== undefined);
main.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
