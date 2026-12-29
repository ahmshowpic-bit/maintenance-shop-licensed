// Run: npx tsx tests/stranded_bootstrap_smoke.ts — two defects the 15:14 diagnostics export exposed.
//
// 1. A computer left in «bootstrapping» after the phone already finished the transfer. The phone marks the pairing verified
//    in the control record the moment it applies the snapshot, and the computer's ack document can be pruned before the
//    computer reads it. The computer then waits for ever: every exchange takes the transfer path and moves nothing, and the
//    reconcile pass returns before it builds a client (it only runs on a verified device), so its record freezes at the last
//    pass that did run. adoptVerifiedBootstrap ends that by adopting what the control record already says.
// 2. The quiet-feed guard fired on a healthy, idle shop. It required peerPending === 0 — «the peer owes us nothing» — and
//    then called our feed quiet, so every heartbeat from the peer rebuilt a listener that was working. It must fire only
//    when the peer HAS rows waiting for us and our feed delivered none.
import { makeWorld, claim, pairAndBootstrap, checker } from './protocol_harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { adoptVerifiedBootstrap, localBootstrap, readControl, writeControl } from '../backend/src/core/sync/protocol';
import { createPeerFeedHealthGuard, PEER_FEED_QUIET_MS } from '../backend/src/core/sync/supervisor';

const { check, done } = checker();

// ---------------------------------------------------------------- 2. the quiet-feed guard, on its own clock
{
  const feed = (peerPending: number) => {
    const guard = createPeerFeedHealthGuard();
    const t0 = Date.parse('2026-12-29T13:00:00.000Z');
    let fired = false;
    for (let i = 0; i < 6; i++) {
      fired = guard({
        peerAt: new Date(t0 + i * 60_000).toISOString(),
        lastExchangeAt: new Date(t0 - 30 * 60_000).toISOString(),   // nothing has moved for half an hour
        listenerLastAt: new Date(t0 - 30 * 60_000).toISOString(),
        delivered: 0,
        peerPending,
        now: t0 + i * 60_000 + PEER_FEED_QUIET_MS,
      }) || fired;
    }
    return fired;
  };
  check('a quiet shop where the peer owes nothing is not a dead feed', feed(0) === false);
  check('a peer with rows waiting and a feed that delivered nothing IS a dead feed', feed(3) === true);
}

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

done();
