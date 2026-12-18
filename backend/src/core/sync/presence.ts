/**
 * Presence, truthfully: is the other device actually open right now?
 *
 * Live v87: the owner closed the computer app and the phone still said
 * «الكمبيوتر متصل الآن» over a receiving spinner, because presence was derived
 * from the last local transfer-progress timestamp — activity this device
 * recorded, not the peer being alive. Progress is not presence.
 *
 * Each authorised installation heartbeats into devices/{role} — a document the
 * published rules already fence to exactly that identity and journal instance —
 * at most once per HEARTBEAT_INTERVAL_MS while its exchange tick runs (app
 * open; closing/locking stops the tick, so the heartbeat simply stops). The
 * peer reads that document at most once per PRESENCE_READ_INTERVAL_MS and
 * judges by Firestore's own updateTime, never the writer's clock (a computer
 * clock an hour ahead must not look alive for an hour after it closes).
 * A heartbeat older than PRESENCE_EXPIRY_MS means offline, with last-seen
 * shown as last-seen — never as connected.
 *
 * Spark economy: the old announce wrote every 5s tick (~17k writes/day open);
 * 45s is ~1.9k/day, and bounded reads are ~5.8k/day worst case, both far
 * inside the free plan alongside ordinary sync.
 */
import type { ADb } from '../database/adb';
import { ensureInstance } from './instance';
import type { FirestoreClient } from './firestoreClient';
import type { DeviceRole } from './protocol';
import { emptyBackupCoordination, type BackupCoordinationState } from './backupCoordination';
import { owingCustomers, owingDigest, ownPendingCount, PEER_OWING_KEYS } from './compare';

export const HEARTBEAT_INTERVAL_MS = 30_000;
// Hysteresis: six heartbeats of grace. Normal jitter (a busy tick, a slow
// network, the phone's 15s safety tick) must never flip «متصل» to «غير متصل»
// and back; only a truly closed peer expires.
export const PRESENCE_EXPIRY_MS = 180_000;
export const PRESENCE_READ_INTERVAL_MS = 15_000;

const OWN_AT_KEY = 'sync_presence_own_at';
const PEER_AT_KEY = 'sync_presence_peer_at';
const PEER_READ_AT_KEY = 'sync_presence_peer_read_at';
const OWN_DIGEST_KEY = 'sync_presence_own_digest';
const OWN_PENDING_KEY = 'sync_presence_own_pending';
const OWN_RECONCILE_PUBLISHED_KEY = 'sync_presence_own_reconcile';
const PEER_RECONCILE_KEY = 'sync_peer_reconcile_state';
export const RECONCILE_STATE_KEY = 'sync_reconcile_state';
/** shared with protocol.ts stall detection: peer return grants a fresh stall window */
const PROGRESS_AT_KEY = 'sync_bootstrap_progress_at';
/** Daily-backup coordination rides the heartbeat: own claim/done published, peer's stored. */
const BACKUP_KEYS = {
  ownClaimDay: 'backup_claim_day', ownClaimAt: 'backup_claim_at',
  ownDoneDay: 'backup_done_day', ownDoneAt: 'backup_done_at',
  peerClaimDay: 'backup_peer_claim_day', peerClaimAt: 'backup_peer_claim_at',
  peerDoneDay: 'backup_peer_done_day', peerDoneAt: 'backup_peer_done_at',
} as const;

export async function storedBackupCoordination(db: ADb): Promise<BackupCoordinationState> {
  const out = emptyBackupCoordination();
  for (const [field, key] of Object.entries(BACKUP_KEYS)) {
    (out as unknown as Record<string, string | null>)[field] = (await setting(db, key)) || null;
  }
  return out;
}
/** Claim today's upload (before uploading) / record it done (after verified upload). */
export async function recordBackupClaim(db: ADb, day: string, atIso: string): Promise<void> {
  await putSetting(db, BACKUP_KEYS.ownClaimDay, day); await putSetting(db, BACKUP_KEYS.ownClaimAt, atIso);
  await putSetting(db, OWN_AT_KEY, ''); // force the next tick to publish the claim at once
}
export async function recordBackupDone(db: ADb, day: string, atIso: string): Promise<void> {
  await putSetting(db, BACKUP_KEYS.ownDoneDay, day); await putSetting(db, BACKUP_KEYS.ownDoneAt, atIso);
  await putSetting(db, OWN_AT_KEY, '');
}

const setting = async (db: ADb, key: string): Promise<string | null> =>
  (await db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', key))?.value ?? null;
const putSetting = async (db: ADb, key: string, value: string): Promise<void> => {
  await db.run(`INSERT INTO settings (key, value) VALUES (?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`, key, value);
};

export interface PeerPresence {
  /** true = heartbeat fresh, false = heartbeat expired, null = never seen (unknown, not offline) */
  peerOnline: boolean | null;
  peerLastSeenAt: string | null;
}

/** Pure judgement, fake-clock testable: fresh heartbeat = connected, expired = offline. */
export function peerPresence(peerLastSeenAt: string | null, nowMs: number = Date.now()): PeerPresence {
  if (!peerLastSeenAt) return { peerOnline: null, peerLastSeenAt: null };
  const at = Date.parse(peerLastSeenAt);
  if (Number.isNaN(at)) return { peerOnline: null, peerLastSeenAt: null };
  return { peerOnline: nowMs - at < PRESENCE_EXPIRY_MS, peerLastSeenAt };
}

/** Bounded cadence: a write/read is due only once per interval, however often the tick runs. */
export function presenceDue(lastAt: string | null, nowMs: number, intervalMs: number): boolean {
  if (!lastAt) return true;
  const at = Date.parse(lastAt);
  return Number.isNaN(at) || nowMs - at >= intervalMs;
}

export async function storedPeerPresence(db: ADb, nowMs: number = Date.now()): Promise<PeerPresence> {
  return peerPresence(await setting(db, PEER_AT_KEY), nowMs);
}

export async function setReconcileState(db: ADb, state: string | null): Promise<void> {
  await putSetting(db, RECONCILE_STATE_KEY, state ?? '');
}

/** Visible reconcile state: own on the computer, the computer's heartbeat state on the phone. */
export async function storedReconcileStatus(db: ADb, role: DeviceRole): Promise<{ reconciling: boolean; reconcileState: string | null }> {
  const state = (await setting(db, role === 'pc' ? RECONCILE_STATE_KEY : PEER_RECONCILE_KEY)) || null;
  const active = state === 'waiting' || state === 'running' || state === 'error';
  if (role === 'android' && active && (await storedPeerPresence(db)).peerOnline === false) {
    return { reconciling: false, reconcileState: null };
  }
  return { reconciling: active, reconcileState: state };
}

/**
 * This device is open: heartbeat, at most once per interval. The attempt time
 * is recorded before the write so a refused heartbeat (phone not yet
 * authorised during pairing) retries on the same bounded cadence, never
 * every 5s tick. Returns true when a write was attempted.
 */
export async function recordHeartbeat(
  db: ADb, client: FirestoreClient, role: DeviceRole, nowMs: number = Date.now(),
): Promise<boolean> {
  const owing = await owingCustomers(db).catch(() => []);
  const digest = owingDigest(owing);
  const pending = await ownPendingCount(db).catch(() => 0);
  const reconcileState = role === 'pc' ? ((await setting(db, RECONCILE_STATE_KEY)) || '') : '';
  const ownAt = await setting(db, OWN_AT_KEY);
  const due = presenceDue(ownAt, nowMs, HEARTBEAT_INTERVAL_MS);
  // A changed owing fingerprint (or a queue that just drained, or reconcile
  // starting/finishing) must not wait out the 45s heartbeat: publish within
  // one presence-read cycle. The 15s floor keeps a refused write bounded.
  const reconcileChanged = role === 'pc' && (await setting(db, OWN_RECONCILE_PUBLISHED_KEY)) !== reconcileState;
  const changed = (await setting(db, OWN_DIGEST_KEY)) !== digest
    || (await setting(db, OWN_PENDING_KEY)) !== String(pending)
    || reconcileChanged;
  // Change-only: a real digest/pending/reconcile change publishes at once;
  // idle heartbeats remain bounded by HEARTBEAT_INTERVAL_MS.
  if (!due && !changed) return false;
  await putSetting(db, OWN_AT_KEY, new Date(nowMs).toISOString());
  const backup = await storedBackupCoordination(db).catch(() => emptyBackupCoordination());
  const ok = await client.publishDevice(role, {
    name: role, at: new Date(nowMs).toISOString(), instance: await ensureInstance(db),
    backupClaimDay: backup.ownClaimDay ?? '', backupClaimAt: backup.ownClaimAt ?? '',
    backupDoneDay: backup.ownDoneDay ?? '', backupDoneAt: backup.ownDoneAt ?? '',
    owingDigest: digest, owingCount: owing.length,
    owingTotal: owing.reduce((sum, r) => sum + r.owed, 0), pending, reconcileState,
  }).then(() => true).catch(() => false); // presence must never break the exchange; next cycle retries
  if (ok) {
    await putSetting(db, OWN_DIGEST_KEY, digest);
    await putSetting(db, OWN_PENDING_KEY, String(pending));
    if (role === 'pc') await putSetting(db, OWN_RECONCILE_PUBLISHED_KEY, reconcileState);
  }
  return true;
}

/**
 * Read the peer's heartbeat (bounded), store its server-stamped time, and
 * report presence. A heartbeat from a different journal instance is an old
 * installation and proves nothing about the authorised peer, so it is
 * ignored. When the peer returns after being offline, the transfer stall
 * window restarts: the paused attempt resumes with a full grace period
 * instead of being discarded as stalled the moment the peer reopens.
 */
export async function refreshPeerPresence(
  db: ADb, client: FirestoreClient, role: DeviceRole,
  peerInstance: string | null = null, nowMs: number = Date.now(), force = false,
): Promise<PeerPresence> {
  const before = await storedPeerPresence(db, nowMs);
  if (!force && !presenceDue(await setting(db, PEER_READ_AT_KEY), nowMs, PRESENCE_READ_INTERVAL_MS)) return before;
  await putSetting(db, PEER_READ_AT_KEY, new Date(nowMs).toISOString());
  const peer: DeviceRole = role === 'pc' ? 'android' : 'pc';
  const info = await client.deviceInfo(peer).catch(() => null);
  if (!info) return before;
  if (peerInstance && info.instance && info.instance !== peerInstance) return before;
  const seenAt = info.updateTime || info.at;
  if (!seenAt || Number.isNaN(Date.parse(seenAt))) return before;
  await putSetting(db, PEER_AT_KEY, seenAt);
  await putSetting(db, BACKUP_KEYS.peerClaimDay, info.backupClaimDay ?? '');
  await putSetting(db, BACKUP_KEYS.peerClaimAt, info.backupClaimAt ?? '');
  await putSetting(db, BACKUP_KEYS.peerDoneDay, info.backupDoneDay ?? '');
  await putSetting(db, BACKUP_KEYS.peerDoneAt, info.backupDoneAt ?? '');
  await putSetting(db, PEER_OWING_KEYS.digest, info.owingDigest ?? '');
  await putSetting(db, PEER_OWING_KEYS.count, String(info.owingCount ?? 0));
  await putSetting(db, PEER_OWING_KEYS.total, String(info.owingTotal ?? 0));
  await putSetting(db, PEER_OWING_KEYS.pending, String(info.pending ?? 0));
  await putSetting(db, PEER_RECONCILE_KEY, info.reconcileState ?? '');
  const after = peerPresence(seenAt, nowMs);
  if (before.peerOnline === false && after.peerOnline === true) {
    await putSetting(db, PROGRESS_AT_KEY, new Date(nowMs).toISOString());
  }
  return after;
}
