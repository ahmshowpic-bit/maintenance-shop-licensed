import assert from 'node:assert/strict';
import { createPeerFeedHealthGuard, createPeerFeedRestartGuard, PEER_FEED_QUIET_MS, PEER_FEED_REBUILD_COOLDOWN_MS, shouldTouchFirebase } from '../backend/src/core/sync/supervisor';

const idle = {
  verified: true, listenerLive: true, pending: 0, peerPending: 0, waiting: 0,
  conflicts: 0, duplicates: 0, reconcileNeeded: false, backupDue: false, pairingOrTransfer: false,
};
assert.equal(shouldTouchFirebase({ ...idle, listenerDeadCatchupDue: false }), false, 'a live listener with the catch-up not due makes zero calls');
assert.equal(shouldTouchFirebase({ ...idle, listenerDeadCatchupDue: true }), true, 'the catch-up read is due on its own clock, whatever the listener claims');
assert.equal(shouldTouchFirebase({ ...idle, peerHasWork: true }), true, 'peer work opens the gate with a live listener');
assert.equal(shouldTouchFirebase({ ...idle, peerHasWork: true, visible: false }), false, 'hidden still makes zero calls');
assert.equal(shouldTouchFirebase({ ...idle, peerHasWork: true, paired: false }), false, 'unpaired still makes zero calls');

const guard = createPeerFeedHealthGuard();
const base = Date.parse('2026-12-26T10:00:00.000Z');
const sample = {
  lastExchangeAt: new Date(base).toISOString(), listenerLastAt: null,
  delivered: 0, peerPending: 0,
};
assert.equal(guard({ ...sample, peerAt: new Date(base + 10_000).toISOString(), now: base + 20_000 }), false, 'first quiet observation only starts timer');
assert.equal(guard({ ...sample, peerAt: new Date(base + 10_000).toISOString(), now: base + 25_000 }), false, 'two probes are not enough before two minutes');
assert.equal(guard({ ...sample, peerAt: new Date(base + 60_000).toISOString(), now: base + 80_000 }), false, 'one advancing heartbeat is still inside the quiet window');
assert.equal(guard({ ...sample, peerAt: new Date(base + 120_000).toISOString(), now: base + 140_000 }), true, 'two minutes plus two probes and advancing heartbeat mark the feed quiet');
assert.equal(guard({ ...sample, peerAt: new Date(base + 120_000).toISOString(), delivered: 1, now: base + 145_000 }), false, 'a delivered row resets quiet detection');
assert.equal(guard({ ...sample, peerAt: new Date(base + 120_000).toISOString(), delivered: 1, peerPending: 2, now: base + 150_000 }), false, 'reported peer work suppresses the no-work feed guard');

const restart = createPeerFeedRestartGuard();
assert.equal(restart({ ...sample, peerAt: new Date(base + 10_000).toISOString(), now: base + 20_000 }), false, 'restart guard shares the sustained quiet predicate');
assert.equal(restart({ ...sample, peerAt: new Date(base + 60_000).toISOString(), now: base + 80_000 }), false, 'restart guard waits for quiet interval');
assert.equal(restart({ ...sample, peerAt: new Date(base + 120_000).toISOString(), now: base + 140_000 }), true, 'first sustained quiet window allows a restart');
assert.equal(restart({ ...sample, peerAt: new Date(base + 130_000).toISOString(), now: base + 145_000 }), false, 'restart cooldown blocks repeated restarts');
assert.equal(restart({ ...sample, peerAt: new Date(base + 600_000).toISOString(), now: base + 140_000 + PEER_FEED_REBUILD_COOLDOWN_MS }), true, 'restart is allowed again after the ten-minute cooldown');
assert.equal(PEER_FEED_QUIET_MS, 120_000);
console.log('PASS peer-work gate opens only on work, and silent-feed guard requires advancing heartbeats, two minutes, two probes and no delivery');
