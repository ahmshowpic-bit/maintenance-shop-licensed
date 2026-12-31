/**
 * A stopped engine is replaced, not waited on.
 *
 * Why this test exists: on 31 Dec the sync engine stopped answering three times (12:15, 16:58, 16:59) and then for good
 * at 18:11. The service keeps ONE running promise and returns it to every later tick, and it is cleared only in
 * `.finally()`; the protocol keeps one global operation chain. A run that never settles therefore owns both, every
 * later tick joins the dead run, and nothing at all is written — the app.log showed one no-op completion at 18:11:04
 * and then 37 minutes of silence while the window kept saying «جارٍ المزامنة». The only cure was closing the program
 * from the tray, which is a manual repair the owner should never have to do.
 *
 * What this asserts:
 *   1. a call the engine never answers is refused («busy»), as before;
 *   2. once the grace has passed with no answer at all, the engine is RESTARTED and the log names the call it died on;
 *   3. the replacement answers the next call, so the loop carries on by itself;
 *   4. the number of restarts is bounded per session.
 *
 * Run from the repo root: npx tsx tests/sync_wedge_restart_smoke.ts (scripts/run-smoke.mjs runs it).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSyncHost } from '../electron/syncHost';

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, extra = ''): void => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); ok ? pass++ : fail++; };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wedge-'));
const counterFile = path.join(dir, 'instances.txt');
const workerFile = path.join(dir, 'wedged-worker.cjs');
// Instance 1 says it is ready and then never answers a call. Every later instance answers normally.
fs.writeFileSync(workerFile, `
const { parentPort } = require('node:worker_threads');
const fs = require('node:fs');
const counter = process.env.FM_WEDGE_COUNTER;
let n = 0;
try { n = Number(fs.readFileSync(counter, 'utf8')) || 0; } catch {}
n += 1;
fs.writeFileSync(counter, String(n));
parentPort.postMessage({ type: 'ready' });
parentPort.on('message', (m) => {
  if (!m || m.type !== 'call') return;
  if (n === 1) return;                       // wedged: no answer, ever
  parentPort.postMessage({ type: 'result', id: m.id, ok: true, value: { pending: 0, conflicts: 0, notices: 0, dropped: 0, review: 0 } });
});
`);
process.env.FM_WEDGE_COUNTER = counterFile;

const lines: Array<{ level: string; message: string; extra?: Record<string, string | number> }> = [];
const host = createSyncHost({
  workerFile,
  dbPath: path.join(dir, 'unused.db'),
  key: Buffer.alloc(32),
  allowed: true,
  idToken: async () => null,
  callTimeoutMs: 40,
  wedgeGraceMs: 120,
  wedgeRestartCap: 2,
  readyTimeoutMs: 5_000,
  log: (level, message, extra) => lines.push({ level, message, extra }),
});

const reason = async (fn: () => Promise<unknown>): Promise<string> => {
  try { await fn(); return 'no error'; } catch (e) { return String((e as Error)?.message ?? e); }
};

// 1) the first unanswered call is refused as busy — the engine may simply be reading the journal
const first = await reason(() => host.service.status());
check('an unanswered call is refused, and it is not yet called a stall', first === 'the sync engine is busy', first);

// 2) past the grace with no answer at all, the engine is restarted and the log says which call it died on
await sleep(140);
const second = await reason(() => host.service.status());
check('the call that crosses the grace ends the old engine', second === 'the sync engine was restarted', second);
const restart = lines.find((l) => l.message === 'sync engine stopped answering; restarting it');
check('the restart is written to the log', !!restart, restart ? `${restart.level}` : 'no line');
check('the log names the call it died on', restart?.extra?.method === 'status', String(restart?.extra?.method ?? ''));
check('the log says how long it had been silent', Number(restart?.extra?.forMs ?? 0) >= 120, String(restart?.extra?.forMs ?? 0));

// 3) the replacement answers, so the loop carries on without anyone closing the program
let answered: { pending?: number } | null = null;
for (let i = 0; i < 60 && !answered; i += 1) {
  try { answered = await host.service.status() as { pending?: number }; } catch { await sleep(50); }
}
check('the restarted engine answers the next call', answered?.pending === 0, JSON.stringify(answered));
// The counter is written by the worker itself, so it can land a moment after the call is answered: give it the same
// grace the restart path gives, instead of reading the file once and calling a start that happened a miss.
let instances = Number(fs.readFileSync(counterFile, 'utf8'));
for (let i = 0; i < 60 && instances < 2; i += 1) { await sleep(50); instances = Number(fs.readFileSync(counterFile, 'utf8')); }
check('a second engine was actually started', instances === 2, String(instances));

// 4) bounded: a session cannot restart the engine for ever
const restartLines = lines.filter((l) => l.message === 'sync engine stopped answering; restarting it').length;
check('restarts are bounded per session', restartLines <= 2, String(restartLines));

host.dispose();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
