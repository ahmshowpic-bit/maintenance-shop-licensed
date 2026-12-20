/**
 * 5,533 booked twice: the two places that could mint a SECOND identity for one movement, and the proof that neither
 * can any more.
 *   1. A row the database refused is retried by `applyRejectedRow`. It used to derive its sync uid from a fresh random
 *      value, so every retry could publish the same movement under a new identity and the other device booked it again.
 *      Now the identity is derived from the change's own identity (table, remote row id, peer), so a retry is a no-op.
 *   2. The snapshot backfill gave a row that lost its uid (an old wipe dropped the mapping) a random uid, so the same
 *      row travelled under a new identity on every snapshot tick. Now it is derived from the row's own place in this
 *      database, so the same row comes back with the same uid.
 * Run from the repo root: node --import tsx tests/sync_uid_identity_smoke.ts
 */
import { makeWorld, claim, count, checker } from './protocol_harness';
import { publishBootstrap, readControl } from '../backend/src/core/sync/protocol';
import { applyRejectedRow } from '../backend/src/core/sync/conflicts';
import { holdRejected } from '../backend/src/core/sync/merge';

const { check, done } = checker();
const { pc } = await makeWorld();
await claim(pc);

// ── 1. the same refused movement, retried: one row, one identity, the balance never moves twice ─────────────────────
const balance = async () => await count(pc.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions');
const rows = async () => await count(pc.db, 'SELECT COUNT(*) AS n FROM capital_transactions');
const arrival = { id: 9001, amount: 4700, kind: 'deposit', note: 'إيداع', created_at: '2026-12-13T10:00:00.000Z' };
const refuse = async () => holdRejected(pc.db, {
  tbl: 'capital_transactions', remoteId: 9001, peer: 'phone', row: { ...arrival }, message: 'refused once',
});
await refuse();
const cid = (await pc.db.get<{ id: number }>("SELECT id FROM sync_conflict WHERE tbl = 'capital_transactions' AND remote_id = 9001"))?.id ?? 0;
check('the refused movement is held as a question, not dropped', cid > 0 && (await rows()) === 0);
const first = await applyRejectedRow(pc.db, cid);
check('answering «جرّبه تاني» books it once', first.applied && (await rows()) === 1 && (await balance()) === 4700, `rows=${await rows()} balance=${await balance()}`);
const uidOf = async (localId: number) => (await pc.db.get<{ uid: string }>('SELECT uid FROM sync_uid WHERE tbl = ? AND local_id = ?', 'capital_transactions', localId))?.uid ?? '';
const uid1 = await uidOf(first.localId);

// the same row is refused again (the row it needed arrived late) and retried
await refuse();
const second = await applyRejectedRow(pc.db, cid);
check('a retry does not book the same movement a second time', (await rows()) === 1 && (await balance()) === 4700, `rows=${await rows()} balance=${await balance()}`);
check('and it comes back under the identity it already had', second.applied && second.localId === first.localId && (await uidOf(second.localId)) === uid1,
  `localId ${first.localId} vs ${second.localId}, uid ${uid1.slice(0, 8)} vs ${(await uidOf(second.localId)).slice(0, 8)}`);
check('the derived identity is stable, not a fresh random value', uid1.length >= 16 && uid1.startsWith('r-'), uid1.slice(0, 12));

// ── 2. a snapshot row that lost its uid gets the same identity back ─────────────────────────────────────────────────
await pc.db.run("INSERT INTO capital_transactions (amount, kind, note) VALUES (8100,'deposit','حركة')");
const lost = await pc.db.get<{ id: number }>("SELECT id FROM capital_transactions WHERE amount = 8100");
const lostId = lost?.id ?? 0;
await pc.db.run("DELETE FROM sync_uid WHERE tbl = 'capital_transactions' AND local_id = ?", lostId);
const control = await readControl(pc.client);
const generation = control?.generation ?? 1;
const snapshotOnce = async (): Promise<string> => {
  await publishBootstrap(pc.db, pc.client, generation, control?.phoneInstance ?? '');
  return await uidOf(lostId);
};
const backfilled = await snapshotOnce();
check('the snapshot backfills the missing uid', backfilled.length >= 16, backfilled.slice(0, 12));
check('the backfilled identity is derived, not random', backfilled.startsWith('l-'), backfilled.slice(0, 12));
const uidsAfterFirst = await count(pc.db, "SELECT COUNT(*) AS n FROM sync_uid WHERE tbl = 'capital_transactions'");
// the mapping is dropped again (that is what the old wipe did) and the snapshot runs again
await pc.db.run("DELETE FROM sync_uid WHERE tbl = 'capital_transactions' AND local_id = ?", lostId);
const again = await snapshotOnce();
check('the same row gets the same identity back, so the other device cannot see a new movement', again === backfilled,
  `${backfilled.slice(0, 12)} vs ${again.slice(0, 12)}`);
check('and only one identity exists for it', (await count(pc.db, "SELECT COUNT(*) AS n FROM sync_uid WHERE tbl = 'capital_transactions'")) === uidsAfterFirst,
  `${await count(pc.db, "SELECT COUNT(*) AS n FROM sync_uid WHERE tbl = 'capital_transactions'")} vs ${uidsAfterFirst}`);

done();
