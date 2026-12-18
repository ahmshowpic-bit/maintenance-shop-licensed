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
import { owingCustomers, owingDigest, ownPendingCount, PEER_OWING_KEYS } from './compare';
import { publishBootstrap, writeControl, type ControlState } from './protocol';
import type { FirestoreClient } from './firestoreClient';
import { setReconcileState } from './presence';

export const RECONCILE_COOLDOWN_MS = 3_600_000;
const LAST_KEY = 'sync_owing_reconcile_at';
const PAIR_KEY = 'sync_owing_reconcile_pair';


export interface ReconcileDecisionInput {
  verified: boolean; peerOnline: boolean | null;
  mine: string; peer: string | null;
  ownPending: number; peerPending: number | null;
  lastAttemptAt: string | null; nowMs: number;
  lastPair?: string | null; pair?: string;
}

/** Pure decision, fake-clock testable. */
export function decideReconcile(i: ReconcileDecisionInput): boolean {
  if (!i.verified || i.peerOnline !== true) return false;
  if (!i.peer || i.peer === i.mine) return false;
  if (i.ownPending > 0 || i.peerPending === null || i.peerPending > 0) return false;
  if (i.lastAttemptAt) {
    const at = Date.parse(i.lastAttemptAt);
    if (!Number.isNaN(at) && i.nowMs - at < RECONCILE_COOLDOWN_MS && (!i.pair || i.lastPair === i.pair)) return false;
  }
  return true;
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
  const mine = owingDigest(await owingCustomers(db));
  const peer = await setting(db, PEER_OWING_KEYS.digest);
  if (peer && peer === mine) {
    await setReconcileState(db, null);
    await db.run('DELETE FROM settings WHERE key IN (?, ?)', LAST_KEY, PAIR_KEY).catch(() => undefined);
    return false;
  }
  const peerPendingRaw = await setting(db, PEER_OWING_KEYS.pending);
  const openConflicts = (await db.get<{ n: number }>(
    'SELECT COUNT(*) AS n FROM sync_conflict WHERE resolved_at IS NULL').catch(() => null))?.n ?? 0;
  const pair = `${mine}|${peer ?? ''}`;
  const go = decideReconcile({
    verified: true, peerOnline, mine, peer,
    ownPending: (await ownPendingCount(db)) + openConflicts,
    peerPending: peerPendingRaw === null || peerPendingRaw === '' ? null : Number(peerPendingRaw),
    lastAttemptAt: await setting(db, LAST_KEY), nowMs,
    lastPair: await setting(db, PAIR_KEY), pair,
  });
  if (!go) { await setReconcileState(db, 'waiting'); return false; }
  await setReconcileState(db, 'running');
  const generation = control.generation + 1;
  try {
    await writeControl(client, { ...control, generation, phoneState: 'bootstrapping' });
    await db.run("UPDATE sync_bootstrap SET state = 'bootstrapping', generation = ?, detail = 'owing-reconcile' WHERE id = 1", generation);
    await publishBootstrap(db, client, generation, control.phoneInstance);
  } catch (e) {
    // No cooldown stamp on failure: the next tick retries, and the card
    // shows the reconcile is still running instead of waiting in silence.
    await setReconcileState(db, 'error');
    throw e;
  }
  await putSetting(db, LAST_KEY, new Date(nowMs).toISOString());
  await putSetting(db, PAIR_KEY, pair);
  return true;
}
