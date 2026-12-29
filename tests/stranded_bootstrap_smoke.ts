// Run: npx tsx tests/stranded_bootstrap_smoke.ts — the defect the 15:14 diagnostics export exposed.
//
// 1. A computer left in «bootstrapping» after the phone already finished the transfer. The phone marks the pairing verified
//    in the control record the moment it applies the snapshot, and the computer's ack document can be pruned before the
//    computer reads it. The computer then waits for ever: every exchange takes the transfer path and moves nothing, and the
//    reconcile pass returns before it builds a client (it only runs on a verified device), so its record freezes at the last
//    pass that did run. adoptVerifiedBootstrap ends that by adopting what the control record already says.
import { makeWorld, claim, pairAndBootstrap, checker } from './protocol_harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { adoptVerifiedBootstrap, localBootstrap, readControl, writeControl } from '../backend/src/core/sync/protocol';

const { check, done } = checker();

// ---------------------------------------------------------------- 1. the stranded bootstrap
const { pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('محمد','01000000001')");
await pairAndBootstrap(pc, phone);
await firestoreExchange(pc.db, pc.ctx);
const generation = (await localBootstrap(pc.db)).generation;
const control = await readControl(pc.client);
check('after pairing the control record says the phone is verified', control?.phoneState === 'verified', `phoneState=${control?.phoneState}`);

// The stranded state: the computer's local row says bootstrapping at a generation the phone already completed.
await pc.db.run("UPDATE sync_bootstrap SET state = 'bootstrapping', detail = 'auto-restart' WHERE id = 1");
check('the computer is stranded in bootstrapping', (await localBootstrap(pc.db)).state === 'bootstrapping');

check('the transfer the phone already finished is adopted, not waited on',
  (await adoptVerifiedBootstrap(pc.db, pc.client)) === true);
check('and the computer is verified again', (await localBootstrap(pc.db)).state === 'verified',
  (await localBootstrap(pc.db)).state);
check('its generation did not change', (await localBootstrap(pc.db)).generation === generation);
check('adopting again is a no-op', (await adoptVerifiedBootstrap(pc.db, pc.client)) === false);

// A transfer that is genuinely still running must NOT be adopted: the phone has not marked itself verified yet.
await pc.db.run("UPDATE sync_bootstrap SET state = 'bootstrapping', detail = 'publishing' WHERE id = 1");
const running = { ...control!, phoneState: 'bootstrapping' as const };
await writeControl(pc.client, running);
check('a transfer the phone has not finished is left alone', (await adoptVerifiedBootstrap(pc.db, pc.client)) === false);
check('and the computer stays bootstrapping', (await localBootstrap(pc.db)).state === 'bootstrapping');

// ---------------------------------------------------------------- 3. a stuck pending state must not silence the banner
{
  const { storedFigureMismatches, recordPeerHeartbeat } = await import('../backend/src/core/sync/presence');
  const now = Date.parse('2026-12-29T23:00:00.000Z');
  await pc.db.run("INSERT INTO settings (key, value) VALUES ('sync_presence_peer_figures', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    JSON.stringify({ profit: 1843, drawer: 0, stockValue: 40432.5, customerRemaining: 3325, supplierDue: 4883 }));
  await pc.db.run("INSERT INTO settings (key, value) VALUES ('sync_presence_own_figures', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    JSON.stringify({ profit: 3423, drawer: 920, stockValue: 38307.5, customerRemaining: 3325, supplierDue: 4815 }));
  await recordPeerHeartbeat(pc.db, 23, new Date(now).toISOString());
  const first = await storedFigureMismatches(pc.db, now);
  check('a fresh pending state explains the difference and stays quiet', first.length === 0, `${first.length}`);
  const later = await storedFigureMismatches(pc.db, now + 11 * 60_000);
  check('the same pending state ten minutes later speaks again', later.length === 4, `${later.length} differences`);
}

done();
