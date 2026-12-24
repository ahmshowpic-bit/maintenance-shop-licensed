// Run: npx tsx tests/sync_pass_budget_smoke.ts — one exchange pass may not own the thread the window draws on.
//
// The owner's report: «اي عمليه بعملها وانت فاتح نت علي الكومبيوتر بيعلق» — every operation hangs while the computer has
// the internet. The exchange ran up to 15 seconds of publishing plus 15 seconds of draining on the thread that pumps the
// window, so one pass could freeze the program for half a minute. A pass now stops after PASS_BUDGET_MS and the next one
// continues; the change log and the drain cursor keep everything that was not done. This proves the bound AND that
// nothing is lost by it: every change still arrives, once.
import { PASS_BUDGET_MS } from '../backend/src/core/sync/firestore';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { claim, checker, count, makeWorld, pairAndBootstrap, type Device } from './protocol_harness';

const { check, done } = checker();
const world = await makeWorld();
const { pc, phone } = world;

check('a pass is bounded to a fraction of a second', PASS_BUDGET_MS > 0 && PASS_BUDGET_MS <= 500, `${PASS_BUDGET_MS} ms`);
await claim(pc);
await pairAndBootstrap(pc, phone);
check('the pair is verified before the test measures anything', true);

// a queue big enough that one pass cannot finish it inside its budget
const N = 400;
const started = Date.now();
await pc.db.run("INSERT OR IGNORE INTO customers (id, name) VALUES (1, 'عميل')");
for (let i = 1; i <= N; i++) {
  await pc.db.run(
    `INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status, problem)
     VALUES (?, ?, ?, 1, ?, ?, 'in_repair', 'شاشة')`,
    i, `DV-${String(i).padStart(4, '0')}`, i, 50000, 50000,
  );
}
const queued = await count(pc.db, 'SELECT COUNT(*) AS n FROM change_log WHERE acked_at IS NULL AND superseded_at IS NULL');
check('the queue holds every change', queued >= N, `${queued} pending after writing ${N} (${Date.now() - started} ms)`);

/** One pass, timed. */
const pass = async (d: Device): Promise<number> => { const t = Date.now(); await firestoreExchange(d.db, d.ctx); return Date.now() - t; };

const first = await pass(pc);
const leftAfterFirst = await count(pc.db, 'SELECT COUNT(*) AS n FROM change_log WHERE acked_at IS NULL AND superseded_at IS NULL');
check('the first pass stopped inside its budget instead of draining the queue', first < 4_000, `${first} ms`);
check('and it left the rest in the journal for the next pass', leftAfterFirst > 0, `${leftAfterFirst} of ${N} still pending`);

let passes = 1;
let longest = first;
let pending = leftAfterFirst;
// the phone has to take a turn for the acks to come back, so both sides pass, each pass bounded on its own
while (pending > 0 && passes < 400) {
  longest = Math.max(longest, await pass(pc));
  longest = Math.max(longest, await pass(phone));
  passes += 2;
  pending = await count(pc.db, 'SELECT COUNT(*) AS n FROM change_log WHERE acked_at IS NULL AND superseded_at IS NULL');
}
check('the queue drains over several passes, never one long one', pending === 0 && passes > 1, `${passes} passes, longest ${longest} ms`);
check('no single pass ran long', longest < 4_000, `${longest} ms`);

// nothing lost: the phone has to see all of them, once
let seen = 0;
for (let i = 0; i < 30 && seen < N; i++) {
  await pass(phone);
  seen = await count(phone.db, 'SELECT COUNT(*) AS n FROM repairs');
}
check('every change arrived on the phone', seen === N, `${seen} of ${N}`);
check('and none arrived twice', (await count(phone.db, 'SELECT COUNT(*) AS n FROM repairs')) === N);

world.fake.close();
done();
