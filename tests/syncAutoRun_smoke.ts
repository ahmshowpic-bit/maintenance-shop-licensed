// Run: npx tsx tests/syncAutoRun_smoke.ts (from the repo root)
//
// He asked for changes to be near-instant with both apps open. On Windows the exchange ran once, when the program opened, so
// an edit made afterwards sat in the journal until he closed and reopened it. SyncService.startAutoRun repeats the SAME run()
// while the program is open — the launch is just its first tick — and run() returns the in-flight promise, so a slow exchange
// delays the next tick instead of stacking on it.
import assert from 'node:assert/strict';
import { SyncService } from '../backend/src/modules/sync/sync.service';

let n = 0; const t = (s: string) => { n++; console.log(`  ✓ ${s}`); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// the smallest service that can be started: it never exchanges here, its run() is replaced by a counter
const svc = new SyncService({ db: null as never, device: 'pc', peer: 'android', drive: () => null });
svc.setQueueSession({} as never, 'token'); // a live session: disconnect must keep the timer off (syncDisconnect_smoke)
let runs = 0; let overlap = false; let active = 0;
(svc as unknown as { run: () => Promise<unknown> }).run = async () => {
  active++; if (active > 1) overlap = true;
  runs++;
  await sleep(5);
  active--;
  return { sent: 0, acknowledged: 0, received: 0, updated: 0, questions: 0, pending: 0, conflicts: 0, notices: 0, skipped: [] };
};

assert.equal(svc.autoRunning(), false);
svc.startAutoRun(20);
assert.equal(svc.autoRunning(), true);
await sleep(75);
assert.ok(runs >= 2, `expected at least two runs, got ${runs}`);
t(`repeats the exchange while the program is open (${runs} runs in 75 ms at a 20 ms interval)`);
assert.equal(overlap, false);
t('never runs two exchanges at once');

svc.startAutoRun(20);                      // a second call must not create a second timer
const before = runs;
await sleep(50);
assert.ok(runs - before <= 4, `a second timer would double the rate (got ${runs - before})`);
t('calling it again does not start a second timer');

svc.stopAutoRun();
assert.equal(svc.autoRunning(), false);
const stopped = runs;
await sleep(60);
assert.equal(runs, stopped);
t('stopping it stops the calls');

console.log(`\n${n} passed, 0 failed`);
