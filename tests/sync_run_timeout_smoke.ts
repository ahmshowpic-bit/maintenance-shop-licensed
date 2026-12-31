/**
 * A run is allowed to finish; a dead engine is still replaced.
 *
 * On 1 Jan 0.5.308's own log showed, at every start: «sync host ready (worker)» → seven seconds → «WARN sync: the sync
 * engine is busy» → silence, with three rows never leaving the computer. The cause was the host's single eight-second
 * call timeout: it is right for a screen asking for the card and wrong for a run, which stages the journal and
 * publishes. The run kept going inside the engine, and the line that would have said «sent …» belonged to the call that
 * had already been rejected — so a working engine was reported as busy and its completion was never printed.
 *
 * What this asserts, on the real host with a worker that behaves as told:
 *   1. a run that takes four times the screen's budget still answers, is not called busy, and its result arrives;
 *   2. a screen call that takes longer than its own budget is still refused — the eight seconds stays for screens;
 *   3. a run the engine never answers is still restarted at the grace, even though its own budget is much longer, so the
 *    wedge protection of 31 Dec is not weakened by the longer run window.
 *
 * Run from the repo root: npx tsx tests/sync_run_timeout_smoke.ts (scripts/run-smoke.mjs runs it).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSyncHost } from '../electron/syncHost';

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, extra = ''): void => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); ok ? pass++ : fail++; };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const reason = async (fn: () => Promise<unknown>): Promise<string> => { try { await fn(); return 'no error'; } catch (e) { return String((e as Error)?.message ?? e); } };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runbudget-'));
const workerFile = path.join(dir, 'slow-worker.cjs');
// Answers a run after 400ms, a status after 400ms too, and a call named 'never' at all. Scaled: the screen's budget is
// 100ms, the run's 2s, the grace 300ms.
fs.writeFileSync(workerFile, `
const { parentPort } = require('node:worker_threads');
parentPort.postMessage({ type: 'ready' });
parentPort.on('message', (m) => {
  if (!m || m.type !== 'call') return;
  if (m.method === 'never') return;
  setTimeout(() => parentPort.postMessage({ type: 'result', id: m.id, ok: true, value: { pending: 0, conflicts: 0, notices: 0, dropped: 0, review: 0, sent: 3 } }), 400);
});
`);
const lines: Array<{ level: string; message: string }> = [];
const host = createSyncHost({
  workerFile,
  dbPath: path.join(dir, 'unused.db'),
  key: Buffer.alloc(32),
  allowed: true,
  idToken: async () => null,
  callTimeoutMs: 100,        // the screen's budget
  runTimeoutMs: 2_000,       // twenty times the screen's, as 180s is to 8s
  wedgeGraceMs: 800,         // the engine answers a working run in 400ms, so the grace never touches it
  wedgeRestartCap: 2,
  readyTimeoutMs: 5_000,
  log: (level, message) => lines.push({ level, message }),
});

// 1) a run slower than the screen's budget is not «busy», and its result arrives
const runResult = await reason(() => (host.service as unknown as { run: () => Promise<{ sent?: number }> }).run());
check('a run that outlasts the screen budget is not refused', runResult === 'no error', runResult);
check('and nothing wrote «busy» for it', !lines.some((l) => l.message === 'sync engine stopped answering; restarting it') && !lines.some((l) => l.level === 'WARN'), JSON.stringify(lines.map((l) => l.message)));

// 2) a screen call keeps its own, shorter budget (status falls back to the cached truth, so it is not the one to test)
const callReason = await reason(() => (host.service as unknown as { conflicts: () => Promise<unknown> }).conflicts());
check('a screen call still gives up on its own eight seconds', /busy|did not answer/.test(callReason), callReason);

// 3) a run that is never answered is restarted at the grace, long before its own budget would expire
const deafDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deaf-'));
const deafWorker = path.join(deafDir, 'deaf-worker.cjs');
fs.writeFileSync(deafWorker, `
const { parentPort } = require('node:worker_threads');
parentPort.postMessage({ type: 'ready' });
parentPort.on('message', () => { /* never answers a call, ever */ });
`);
const deafLines: Array<{ level: string; message: string }> = [];
const deaf = createSyncHost({
  workerFile: deafWorker, dbPath: path.join(deafDir, 'unused.db'), key: Buffer.alloc(32), allowed: true,
  idToken: async () => null, callTimeoutMs: 100, runTimeoutMs: 5_000, wedgeGraceMs: 300, wedgeRestartCap: 1,
  readyTimeoutMs: 5_000, log: (level, message) => deafLines.push({ level, message }),
});
const startedAt = Date.now();
const deafReason = await reason(() => (deaf.service as unknown as { run: () => Promise<unknown> }).run());
const took = Date.now() - startedAt;
check('a run the engine never answers is restarted at the grace, not at its five-second budget',
  deafLines.some((l) => l.message === 'sync engine stopped answering; restarting it') && took < 2_000, `${took}ms, ${deafReason}`);
check('and the caller is told the engine was replaced, not left waiting for ever', /restarted|not running/.test(deafReason), deafReason);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
