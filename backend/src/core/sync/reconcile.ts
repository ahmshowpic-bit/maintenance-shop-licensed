/**
 * Owing anti-entropy: the two devices must read the same debtors.
 *
 * Live v91: the phone's owing list held one extra customer (owing 50) the
 * computer did not, while a shared customer matched to the piastre. The owing
 * computation is identical in both copies, so the records themselves had
 * diverged — bootstrap-era residue or a change that never landed — and no
 * steady-state tick could ever notice, because each side only reads its own
 * journal cursor.
 *
 * Each heartbeat now carries a digest of the owing list (customer uid, owed,
 * repair count). When both devices are verified, present, and their queues
 * are empty, yet the digests differ, the computer — the reference — publishes
 * a fresh snapshot generation and the phone adopts it through the ordinary
 * verified-bootstrap path. No code, no replace prompt, no question: the same
 * shop data, corrected against the reference and continued. A cooldown keeps
 * a persistent mismatch from republishing in a loop, and any pending change
 * or open conflict defers reconciliation until the queue settles, so a
 * steady-state edit in flight is never wiped by the snapshot.
 */
import type { ADb } from '../database/adb';
import { syncDigest, ownPendingCount, PEER_OWING_KEYS } from './compare';
import { publishBootstrap, writeControl, type ControlState } from './protocol';
import type { FirestoreClient } from './firestoreClient';
import { setReconcileState } from './presence';
import { sweepUnjournaled } from './merge';

export const RECONCILE_COOLDOWN_MS = 300_000;
/**
 * A mismatch that survives a republish is not fixed by republishing sooner. Each attempt that leaves the same pair of
 * digests behind waits longer: 5, 15, 30, 60, 120, then 240 minutes. On his database one republish is ~8-10 s of the
 * window's only thread, so the old rule (a full snapshot every 5 minutes, and every 5 SECONDS when the publish failed)
 * was both the «Not Responding» he lives with and a Firestore quota drain that never converged.
 */
export const RECONCILE_BACKOFF_MS: readonly number[] = [5, 15, 30, 60, 120, 240].map((minutes) => minutes * 60_000);
const LAST_KEY = 'sync_owing_reconcile_at';
const PAIR_KEY = 'sync_owing_reconcile_pair';
const ATTEMPTS_KEY = 'sync_owing_reconcile_attempts';
const REASON_KEY = 'sync_owing_reconcile_reason';


export interface ReconcileDecisionInput {
  verified: boolean; peerOnline: boolean | null;
  mine: string; peer: string | null;
  ownPending: number; peerPending: number | null;
  lastAttemptAt: string | null; nowMs: number;
  lastPair?: string | null; pair?: string;
}

/** Pure decision, fake-clock testable. */
export function decideReconcile(i: ReconcileDecisionInput & { cooldownMs?: number }): boolean {
  if (!i.verified || i.peerOnline !== true) return false;
  if (!i.peer || i.peer === i.mine) return false;
  if (i.ownPending > 0 || i.peerPending === null || i.peerPending > 0) return false;
  if (i.lastAttemptAt) {
    const at = Date.parse(i.lastAttemptAt);
    // The wait only applies to the same pair of digests: the moment either side's data changes, this is a new situation
    // and it is worth looking at at once.
    const wait = i.cooldownMs ?? RECONCILE_COOLDOWN_MS;
    if (!Number.isNaN(at) && i.nowMs - at < wait && (!i.pair || i.lastPair === i.pair)) return false;
  }
  return true;
}

/** How long to wait before the next republish, given how many have already left the digests unchanged. */
export function reconcileWaitMs(attempts: number): number {
  return RECONCILE_BACKOFF_MS[Math.max(0, Math.min(attempts, RECONCILE_BACKOFF_MS.length - 1))]!;
}

const setting = async (db: ADb, key: string): Promise<string | null> =>
  (await db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', key))?.value ?? null;
const putSetting = async (db: ADb, key: string, value: string): Promise<void> => {
  await db.run(`INSERT INTO settings (key, value) VALUES (?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`, key, value);
};


/**
 * Computer side, called on every verified exchange (not only a settled one:
 * a tick that sent/read can still end with both queues empty, and gating on
 * sent===0 && read===0 let ordinary traffic starve reconciliation forever).
 * Returns true when a fresh snapshot generation was published for the phone.
 * Mismatch is never silent: waiting/running/error is stored for the card,
 * which shows «جارٍ مطابقة البيانات» with a spinner until digests match.
 */
export async function maybeReconcileOwing(
  db: ADb, client: FirestoreClient, control: ControlState,
  peerOnline: boolean | null, nowMs: number = Date.now(),
): Promise<boolean> {
  if (control.phoneState !== 'verified' || !control.phoneUid) return false;
  const mine = await syncDigest(db);
  const peer = await setting(db, PEER_OWING_KEYS.digest);
  if (peer && peer === mine) {
    // They agree again: the named state, the reason and the growing wait are all cleared.
    await setReconcileState(db, null, null);
    await db.run('DELETE FROM settings WHERE key IN (?, ?, ?, ?)', LAST_KEY, PAIR_KEY, ATTEMPTS_KEY, REASON_KEY).catch(() => undefined);
    return false;
  }
  // A pair that has exchanged successfully is repaired with CHANGES, never with the whole shop. His words: «المفروض
  // اصلا يرفع التغييير بس». The full snapshot is for a first pairing or a device that lost its journal; using it as the
  // steady-state answer to a digest mismatch is what froze his window every five minutes and drained the quota.
  const pairedBefore = Number(await setting(db, 'sync_bootstrap_verified_generation') ?? 0) > 0;
  if (pairedBefore) {
    const pair = `${mine}|${peer ?? ''}`;
    const lastPair = await setting(db, PAIR_KEY);
    const attempts = Number(await setting(db, ATTEMPTS_KEY) ?? 0) || 0;
    // Find the change entries that never left: a row whose agreed baseline differs from what it holds, or that has no
    // baseline at all. Those are published by the ordinary queue on the next tick — no snapshot, no re-staging.
    const swept = await sweepUnjournaled(db).catch(() => ({ journaled: 0, scanned: 0 }));
    if (swept.journaled > 0) {
      await putSetting(db, LAST_KEY, new Date(nowMs).toISOString());
      await putSetting(db, PAIR_KEY, pair);
      await putSetting(db, ATTEMPTS_KEY, String(attempts + 1));
      await putSetting(db, REASON_KEY, 'changes-found').catch(() => undefined);
      await setReconcileState(db, 'running', 'changes-found');
      return false;
    }
    // Nothing here is missing, so the other device holds something this one does not: it has to publish, and this side
    // says so by name instead of rebuilding the shop. The wait grows so the two devices cannot ping-pong snapshots.
    const wait = lastPair === pair ? reconcileWaitMs(attempts) : RECONCILE_COOLDOWN_MS;
    const due = !(await setting(db, LAST_KEY)) || nowMs - Date.parse((await setting(db, LAST_KEY)) ?? '') >= wait || lastPair !== pair;
    if (due) {
      await putSetting(db, LAST_KEY, new Date(nowMs).toISOString());
      await putSetting(db, PAIR_KEY, pair);
      await putSetting(db, ATTEMPTS_KEY, String(attempts + 1));
    }
    const reason = attempts >= RECONCILE_BACKOFF_MS.length - 1 ? 'mismatch-unexplained' : 'peer-ahead';
    await putSetting(db, REASON_KEY, reason).catch(() => undefined);
    await setReconcileState(db, reason === 'mismatch-unexplained' ? 'error' : 'waiting', reason);
    return false;
  }
  const peerPendingRaw = await setting(db, PEER_OWING_KEYS.pending);
  const openConflicts = (await db.get<{ n: number }>(
    'SELECT COUNT(*) AS n FROM sync_conflict WHERE resolved_at IS NULL').catch(() => null))?.n ?? 0;
  const pair = `${mine}|${peer ?? ''}`;
  const lastPair = await setting(db, PAIR_KEY);
  const attempts = Number(await setting(db, ATTEMPTS_KEY) ?? 0) || 0;
  const wait = lastPair === pair ? reconcileWaitMs(attempts) : RECONCILE_COOLDOWN_MS;
  const go = decideReconcile({
    verified: true, peerOnline, mine, peer,
    ownPending: (await ownPendingCount(db)) + openConflicts,
    peerPending: peerPendingRaw === null || peerPendingRaw === '' ? null : Number(peerPendingRaw),
    lastAttemptAt: await setting(db, LAST_KEY), nowMs,
    lastPair, pair, cooldownMs: wait,
  });
  if (!go) {
    // Named, not silent: the card can say it is waiting to compare, and why.
    await setReconcileState(db, 'waiting', lastPair === pair ? `mismatch-waiting:${Math.round(wait / 60_000)}m` : 'mismatch-waiting');
    return false;
  }
  await setReconcileState(db, 'running', 'publishing');
  const generation = control.generation + 1;
  try {
    await writeControl(client, { ...control, generation, phoneState: 'bootstrapping' });
    await db.run("UPDATE sync_bootstrap SET state = 'bootstrapping', generation = ?, detail = 'owing-reconcile' WHERE id = 1", generation);
    await publishBootstrap(db, client, generation, control.phoneInstance);
  } catch (e) {
    // A FAILED publish is stamped too. It used to leave no stamp at all, so a publish that could never succeed was
    // retried on the very next 5-second tick — a full snapshot of the shop, over and over, while he tried to work.
    await putSetting(db, LAST_KEY, new Date(nowMs).toISOString());
    await putSetting(db, PAIR_KEY, pair);
    await putSetting(db, ATTEMPTS_KEY, String(attempts + 1));
    await putSetting(db, REASON_KEY, 'publish-failed').catch(() => undefined);
    await setReconcileState(db, 'error', 'publish-failed');
    throw e;
  }
  await putSetting(db, LAST_KEY, new Date(nowMs).toISOString());
  await putSetting(db, PAIR_KEY, pair);
  await putSetting(db, ATTEMPTS_KEY, String(attempts + 1));
  await putSetting(db, REASON_KEY, 'published').catch(() => undefined);
  return true;
}
