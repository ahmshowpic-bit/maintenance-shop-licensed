/**
 * Every pass prints its identity line - including the passes that leave before the control is read.
 *
 * He is stuck in `bootstrapping` with every publish refused, and the passes that could name the condition are the ones
 * that return at the end of the transfer. Those returns used to leave without a line, so his log carried the refusal
 * and no name for it. The line is also built from the document the pass really sends (the local generation), so a
 * control that moved on is named instead of hidden behind its own value.
 *
 * One world per fixture: the exchange coalescer is keyed by role and identity, and a second call on the same key is
 * queued behind the first - a test that reused a world would read the previous pass's summary, not its own.
 */
import { makeWorld, claim, pairAndBootstrap, checker } from './protocol_harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { readControl, writeControl } from '../backend/src/core/sync/protocol';

const { check, done } = checker();
let n = 0;

async function pairedWorld() {
  n += 1;
  const w = await makeWorld();
  const pc = w.freshPc(`pc-uid-line-${n}`);
  const phone = w.freshPhone(`phone-uid-line-${n}`);
  await claim(pc);
  await pairAndBootstrap(pc, phone);
  return pc;
}

(async () => {
  // 1. a pass that reaches the control: the line says nothing is wrong
  const pc1 = await pairedWorld();
  await pc1.db.run("UPDATE sync_bootstrap SET state = 'verified', detail = NULL WHERE id = 1");
  await pc1.db.run("INSERT INTO settings (key, value) VALUES ('sync_bootstrap_verified_generation', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  const healthy = await firestoreExchange(pc1.db, pc1.ctx);
  check('a healthy pass prints its line', !!healthy.identity, JSON.stringify(healthy.identity ?? null));
  check('a healthy pass names no failing condition', (healthy.identity?.failing.length ?? -1) === 0,
    JSON.stringify(healthy.identity?.failing ?? null));

  // 2. a pass that leaves at the end of the transfer, before any control read: still a line
  const pc2 = await pairedWorld();
  await pc2.db.run("UPDATE sync_bootstrap SET state = 'bootstrapping', detail = NULL WHERE id = 1");
  await pc2.db.run("DELETE FROM settings WHERE key = 'sync_bootstrap_verified_generation'");
  const mid = await firestoreExchange(pc2.db, pc2.ctx);
  check('a pass that leaves mid-transfer still prints its line', !!mid.identity,
    `state=${mid.state}/${String(mid.detail)}`);
  check('that pass names no failing condition while the control agrees', (mid.identity?.failing.length ?? -1) === 0,
    JSON.stringify(mid.identity?.failing ?? null));

  // 3. the control moved on the way a recovery moves it: the line names the generation
  const pc3 = await pairedWorld();
  await pc3.db.run("UPDATE sync_bootstrap SET state = 'bootstrapping', detail = 'waiting-phone-changes' WHERE id = 1");
  await pc3.db.run("DELETE FROM settings WHERE key = 'sync_bootstrap_verified_generation'");
  const before = await readControl(pc3.client);
  if (!before) throw new Error('no control record');
  await writeControl(pc3.client, { ...before, generation: before.generation + 1, phoneUid: '', phoneInstance: '', phoneState: 'none' });
  const stuck = await firestoreExchange(pc3.db, pc3.ctx);
  check('the stuck pass returns from the transfer, not past it', stuck.state === 'bootstrapping',
    `${stuck.state}/${String(stuck.detail)}`);
  check('the stuck pass printed its line', !!stuck.identity, JSON.stringify(stuck.identity ?? null));
  check('the line names the generation the control moved past',
    (stuck.identity?.failing ?? []).includes('generation'), JSON.stringify(stuck.identity?.failing ?? null));
  check('the line shows the two generations apart',
    !!stuck.identity && stuck.identity.controlGeneration !== stuck.identity.deviceGeneration,
    `${stuck.identity?.controlGeneration} vs ${stuck.identity?.deviceGeneration}`);
  const after = await pc3.db.get<{ state: string }>('SELECT state FROM sync_bootstrap WHERE id = 1');
  check('the diagnosis changed no state on its own', after?.state === 'bootstrapping', JSON.stringify(after));
  done();
})().catch((e) => { console.error('FAIL harness:', e); process.exit(1); });
