// Run: npx tsx tests/revision_order_smoke.ts — STEP 2, first slice: the decision a re-send gets.
//
// A re-send must be safe by design, not because an ack said so. This proves the decision function on its own: same revision
// is a duplicate and changes nothing, an older revision is stale and is discarded, a newer one applies — including the
// awkward cases, which are the ones that bit us: the same moment on two devices, a malformed timestamp, and a row this
// device has never seen.
import assert from 'node:assert/strict';
import { compareRevision, revisionAction, type Revision } from '../backend/src/core/sync/revision';

const r = (at: string, seq: number, device = 'android'): Revision => ({ at, seq, device });
const T = (s: number): string => new Date(Date.parse('2026-12-30T00:00:00.000Z') + s).toISOString();

// A row this device has never applied: anything is newer than nothing.
assert.equal(compareRevision(r(T(1000), 5), null), 'newer');
assert.equal(revisionAction('newer'), 'apply');

// The same revision twice — the double re-send the owner lived through — is a duplicate, not an apply.
assert.equal(compareRevision(r(T(1000), 5), r(T(1000), 5)), 'same');
assert.equal(revisionAction('same'), 'discard-duplicate');

// An older revision never overwrites a newer one, whatever its sequence number.
assert.equal(compareRevision(r(T(900), 99), r(T(1000), 5)), 'stale');
assert.equal(revisionAction('stale'), 'discard-stale');

// A newer revision applies, whatever its sequence number.
assert.equal(compareRevision(r(T(1100), 1), r(T(1000), 99)), 'newer');

// Same moment on the SAME device: the sequence decides, and equal sequences are the same change.
assert.equal(compareRevision(r(T(1000), 6), r(T(1000), 5)), 'newer');
assert.equal(compareRevision(r(T(1000), 4), r(T(1000), 5)), 'stale');
assert.equal(compareRevision(r(T(1000), 5), r(T(1000), 5)), 'same');

// Same moment on DIFFERENT devices: the higher sequence wins, so the order stays total; equal sequences cannot be the same
// change, because they were made on two machines, so the incoming one applies rather than being silently dropped.
assert.equal(compareRevision(r(T(1000), 7, 'pc'), r(T(1000), 5, 'android')), 'newer');
assert.equal(compareRevision(r(T(1000), 4, 'pc'), r(T(1000), 5, 'android')), 'stale');
assert.equal(compareRevision(r(T(1000), 5, 'pc'), r(T(1000), 5, 'android')), 'newer');

// A malformed timestamp can never outrank a real one: it is the epoch, so it is stale against anything real.
assert.equal(compareRevision(r('not-a-date', 999), r(T(1000), 1)), 'stale');
assert.equal(compareRevision(r(T(1000), 1), r('not-a-date', 999)), 'newer');

console.log('PASS a re-send is judged by its revision: duplicate discarded, stale discarded, newer applied, order total');
