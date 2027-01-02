/**
 * One unacknowledged row must never stop the shop healing.
 *
 * His machines, 2 Jan: the phone held 200 changes the computer never acknowledged, the computer held 5 the phone never
 * acknowledged, and the reconcile stopped at `queue-busy` for two and a half hours — so the row gap never healed. The
 * reason it could stop for ever: after three quick re-sends `resendTrapped` gave up on a row, and `ownPendingCount`
 * still counted it, which is exactly the gate the pass checks.
 *
 * Proved here: a row that used up its quick attempts is not counted as work in flight; the same row is still retried,
 * on the slow cadence, instead of being dropped; and a row with attempts left is counted and retried as before.
 */
import assert from 'node:assert/strict';
import { makeWorld, claim } from './protocol_harness';
import { ownPendingCount } from '../backend/src/core/sync/compare';
import { resendTrapped, TRAPPED_MAX_TRIES, TRAPPED_SLOW_MS } from '../backend/src/core/sync/protocol';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = ''): void => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

const { pc } = await makeWorld();
await claim(pc);
const put = async (key: string, value: string): Promise<void> => {
  await pc.db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
};

const inserted = await pc.db.run('INSERT INTO categories (name) VALUES (?)', 'Stuck row');
const localId = inserted.lastId;
const log = await pc.db.get<{ seq: number }>(
  "SELECT seq FROM change_log WHERE tbl = 'categories' AND row_id = ? ORDER BY seq DESC LIMIT 1", localId);
assert.ok(log, 'the journal recorded the insert');
const sentAt = new Date(Date.now() - 20 * 60_000).toISOString();
await pc.db.run('UPDATE change_log SET sent_at = ? WHERE seq = ?', sentAt, log.seq);

check('a sent-but-unacked row with attempts left is work in flight', (await ownPendingCount(pc.db)) === 1);

await put(`sync_repair_tries:categories:${localId}`, String(TRAPPED_MAX_TRIES));
check('a row that used up its quick attempts no longer closes the gate', (await ownPendingCount(pc.db)) === 0);

const justNow = Date.now();
await put(`sync_repair_at:categories:${localId}`, new Date(justNow).toISOString());
check('inside the slow window it waits', (await resendTrapped(pc.db, justNow + 60_000)) === 0);
check('after the slow window it is re-sent again, never abandoned', (await resendTrapped(pc.db, justNow + TRAPPED_SLOW_MS + 60_000)) === 1);

console.log(`\n${pass}/${pass + fail} passed`);
// Exit explicitly: the harness leaves a database handle and a fake client open, and on Windows an open handle keeps
// the process alive — which hangs `scripts/run-smoke.mjs` for ever instead of reporting a red suite.
process.exit(fail ? 1 : 0);
