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
 * 60s is ~1.4k/day worst case open, changed-state writes coalesce at 15s,
 * and bounded reads are ~2.9k/day worst case, both far
 * inside the free plan alongside ordinary sync.
 */
import type { ADb } from '../database/adb';
import { ensureInstance } from './instance';
import type { FirestoreClient, HeadlineFigures } from './firestoreClient';
import type { DeviceRole } from './protocol';
import { emptyBackupCoordination, type BackupCoordinationState } from './backupCoordination';
import { owingCustomers, owingDigest, syncDigest, ownPendingCount, PEER_OWING_KEYS } from './compare';
import { SYNC_WIRE_VERSION } from './quota';

export const HEARTBEAT_INTERVAL_MS = 60_000;
// Hysteresis: six heartbeats of grace. Normal jitter (a busy tick, a slow
// network, the phone's 15s safety tick) must never flip «متصل» to «غير متصل»
// and back; only a truly closed peer expires.
export const PRESENCE_EXPIRY_MS = 180_000;
export const PRESENCE_READ_INTERVAL_MS = 60_000;
/** Digest/pending changes coalesce: at most one changed-presence write per this window. */
export const PRESENCE_CHANGE_FLOOR_MS = 15_000;

const OWN_AT_KEY = 'sync_presence_own_at';
const PEER_AT_KEY = 'sync_presence_peer_at';
/** The peer's own last successful exchange: one shared number, read from the document it already writes. */
const PEER_LAST_EXCHANGE_KEY = 'sync_peer_last_exchange_at';
const OWN_LAST_EXCHANGE_KEY = 'sync_last_exchange_at';
const PEER_READ_AT_KEY = 'sync_presence_peer_read_at';
const OWN_DIGEST_KEY = 'sync_presence_own_digest';
const OWN_PENDING_KEY = 'sync_presence_own_pending';
const OWN_RECONCILE_PUBLISHED_KEY = 'sync_presence_own_reconcile';
const PEER_RECONCILE_KEY = 'sync_peer_reconcile_state';
const OWN_BACKUP_SIG_KEY = 'sync_presence_own_backup_sig';
const PEER_SYNC_VERSION_KEY = 'sync_peer_sync_version';
const OWN_FIGURES_KEY = 'sync_presence_own_figures';
const PEER_FIGURES_KEY = 'sync_presence_peer_figures';
export const RECONCILE_REASON_KEY = 'sync_reconcile_reason';
const RECONCILE_STATE_KEY = 'sync_reconcile_state';
const RECONCILE_AT_KEY = 'sync_reconcile_state_at';
/** The last stale flag this device cleared, so the diag can say it happened instead of it being invisible. */
const RECONCILE_HEALED_KEY = 'sync_reconcile_healed';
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
const setting = async (db: ADb, key: string): Promise<string | null> =>
  (await db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', key))?.value ?? null;
const putSetting = async (db: ADb, key: string, value: string): Promise<void> => {
  await db.run(`INSERT INTO settings (key, value) VALUES (?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`, key, value);
};

/** Store only the peer work signal and its server-stamped heartbeat time from an already-read device document. */
export async function recordPeerHeartbeat(db: ADb, pending: unknown, at: string): Promise<boolean> {
  if (!at || !Number.isFinite(Date.parse(at))) return false;
  const n = Number(pending);
  await putSetting(db, PEER_AT_KEY, at);
  await putSetting(db, 'sync_peer_at', at);
  await putSetting(db, PEER_OWING_KEYS.pending, String(Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0));
  return true;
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

/** When the PEER last exchanged successfully, as its own presence document reports it. */
export async function peerLastExchangeAt(db: ADb): Promise<string | null> {
  const v = await setting(db, PEER_LAST_EXCHANGE_KEY);
  return v && !Number.isNaN(Date.parse(v)) ? v : null;
}

/** The one number both screens show: the later of this device's last exchange and the peer's. */
export function sharedLastExchangeAt(own: string | null, peer: string | null): string | null {
  const a = own ? Date.parse(own) : NaN;
  const b = peer ? Date.parse(peer) : NaN;
  if (Number.isFinite(a) && Number.isFinite(b)) return a >= b ? own : peer;
  return Number.isFinite(a) ? own : Number.isFinite(b) ? peer : null;
}

export async function storedPeerPresence(db: ADb, nowMs: number = Date.now()): Promise<PeerPresence> {
  return peerPresence(await setting(db, PEER_AT_KEY), nowMs);
}

/** Wire version the peer announced in its presence doc (0 = older build: plain singles/chunks). */
export async function peerSyncVersion(db: ADb): Promise<number> {
  return Number(await setting(db, PEER_SYNC_VERSION_KEY) ?? 0) || 0;
}

export async function setReconcileState(db: ADb, state: string | null, reason: string | null = null, nowMs: number = Date.now()): Promise<void> {
  await putSetting(db, RECONCILE_STATE_KEY, state ?? '');
  // WHEN it entered that state. Without this the flag was a bare string: a pass that died mid-flight left
  // «جارٍ مطابقة البيانات» on screen for ever, because nothing could tell a running pass from a dead one.
  await putSetting(db, RECONCILE_AT_KEY, state ? new Date(nowMs).toISOString() : '').catch(() => undefined);
  // WHY it is in that state, so the card can say it instead of a spinner with no sentence behind it.
  await putSetting(db, RECONCILE_REASON_KEY, reason ?? '').catch(() => undefined);
}

/** How long a reconcile may stay in a non-final state before it is treated as abandoned. */
export const RECONCILE_STALE_MS = 10 * 60_000;

/**
 * A reconcile flag that has outlived any possible pass is cleared, and the work it was standing for is NOT
 * assumed finished: clearing only removes the flag, so the next exchange re-reads the digests and starts the
 * reconcile again if the two devices still disagree. Returns the state that was cleared, or null.
 */
export async function healStaleReconcile(db: ADb, nowMs: number = Date.now()): Promise<string | null> {
  const state = (await setting(db, RECONCILE_STATE_KEY)) || '';
  if (!state) return null;
  if (state === 'error') return null;              // a recorded failure is a sentence for the card, not a spinner
  const at = Date.parse((await setting(db, RECONCILE_AT_KEY)) || '');
  const age = Number.isNaN(at) ? Number.POSITIVE_INFINITY : nowMs - at;
  if (age < RECONCILE_STALE_MS) return null;
  await setReconcileState(db, null, null, nowMs);
  await putSetting(db, RECONCILE_HEALED_KEY, JSON.stringify({ state, ageMs: Number.isFinite(age) ? Math.round(age) : null, at: new Date(nowMs).toISOString() })).catch(() => undefined);
  return state;
}

/** Visible reconcile state: own on the computer, the computer's heartbeat state on the phone. */
export async function storedReconcileStatus(db: ADb, role: DeviceRole): Promise<{ reconciling: boolean; reconcileState: string | null; reconcileReason: string | null }> {
  const state = (await setting(db, role === 'pc' ? RECONCILE_STATE_KEY : PEER_RECONCILE_KEY)) || null;
  const reason = (await setting(db, RECONCILE_REASON_KEY)) || null;
  const active = state === 'waiting' || state === 'running' || state === 'error';
  if (active && (await storedPeerPresence(db)).peerOnline === false) {
    return { reconciling: false, reconcileState: null, reconcileReason: null };
  }
  return { reconciling: active, reconcileState: state, reconcileReason: state ? reason : null };
}

/**
 * This device is open: heartbeat, at most once per interval. The attempt time
 * is recorded before the write so a refused heartbeat (phone not yet
 * authorised during pairing) retries on the same bounded cadence, never
 * every 5s tick. Returns true when a write was attempted.
 */
export async function recordHeartbeat(
  db: ADb, client: FirestoreClient, role: DeviceRole, nowMs: number = Date.now(),
  headlineFigures?: () => Promise<HeadlineFigures>,
): Promise<boolean> {
  const owing = await owingCustomers(db).catch(() => []);
  const digest = await syncDigest(db).catch(() => owingDigest(owing));
  const pending = await ownPendingCount(db).catch(() => 0);
  const reconcileState = role === 'pc' ? ((await setting(db, RECONCILE_STATE_KEY)) || '') : '';
  const ownAt = await setting(db, OWN_AT_KEY);
  const due = presenceDue(ownAt, nowMs, HEARTBEAT_INTERVAL_MS);
  // A changed owing fingerprint (or a queue that just drained, or reconcile
  // starting/finishing) must not wait out the 45s heartbeat: publish within
  // one presence-read cycle. The 15s floor keeps a refused write bounded.
  const backup = await storedBackupCoordination(db).catch(() => emptyBackupCoordination());
  const backupSig = [backup.ownClaimDay, backup.ownClaimAt, backup.ownDoneDay, backup.ownDoneAt].join('|');
  const reconcileChanged = role === 'pc' && (await setting(db, OWN_RECONCILE_PUBLISHED_KEY)) !== reconcileState;
  const backupChanged = (await setting(db, OWN_BACKUP_SIG_KEY)) !== backupSig;
  const figures = headlineFigures ? await headlineFigures().catch(() => null) : null;
  const figuresSig = figures ? JSON.stringify(figures) : '';
  const changed = (await setting(db, OWN_DIGEST_KEY)) !== digest
    || (await setting(db, OWN_PENDING_KEY)) !== String(pending)
    || reconcileChanged || backupChanged
    || (!!figuresSig && (await setting(db, OWN_FIGURES_KEY)) !== figuresSig);
  // Change-only with a floor: digest/pending churn coalesces for
  // PRESENCE_CHANGE_FLOOR_MS; reconcile/backup decisions publish at once;
  // idle presence refreshes only on HEARTBEAT_INTERVAL_MS.
  const urgent = changed; // fingerprint/queue/backup/reconcile are change-only signals: publish at once, never coalesce
  if (!due && !(changed && (urgent || presenceDue(ownAt, nowMs, PRESENCE_CHANGE_FLOOR_MS)))) return false;
  await putSetting(db, OWN_AT_KEY, new Date(nowMs).toISOString());
  const ok = await client.publishDevice(role, {
    name: role, at: new Date(nowMs).toISOString(), instance: await ensureInstance(db),
    backupClaimDay: backup.ownClaimDay ?? '', backupClaimAt: backup.ownClaimAt ?? '',
    backupDoneDay: backup.ownDoneDay ?? '', backupDoneAt: backup.ownDoneAt ?? '',
    owingDigest: digest, owingCount: owing.length,
    owingTotal: owing.reduce((sum, r) => sum + r.owed, 0), pending, reconcileState, syncVersion: SYNC_WIRE_VERSION,
    // No extra write: the same presence document now also says when this device last exchanged successfully, which is
    // what makes «آخر مزامنة» one number on both screens instead of two local ones that never agree.
    lastExchangeAt: (await setting(db, OWN_LAST_EXCHANGE_KEY)) ?? '',
    ...(figures ? { figures } : {}),
  }).then(() => true).catch(() => false); // presence must never break the exchange; next cycle retries
  if (ok) {
    await putSetting(db, OWN_DIGEST_KEY, digest);
    await putSetting(db, OWN_PENDING_KEY, String(pending));
    if (figuresSig) await putSetting(db, OWN_FIGURES_KEY, figuresSig);
    await putSetting(db, OWN_BACKUP_SIG_KEY, backupSig);
    if (role === 'pc') await putSetting(db, OWN_RECONCILE_PUBLISHED_KEY, reconcileState);
  }
  return true;
}

export interface FigureMismatch {
  key: keyof HeadlineFigures;
  label: string;
  own: number;
  peer: number;
}
const FIGURE_LABELS: Record<keyof HeadlineFigures, string> = {
  profit: 'الأرباح', drawer: 'الدرج', stockValue: 'قيمة المخزون',
  customerRemaining: 'متبقي عند العملاء', supplierDue: 'مستحقات الموردين',
};
const MISMATCH_PENDING_SIG_KEY = 'sync_mismatch_pending_sig';
const MISMATCH_PENDING_SINCE_KEY = 'sync_mismatch_pending_since';
/** The same pending state for this long is not progress, and the warning must speak again. */
const PENDING_STUCK_MS = 10 * 60_000;

export async function storedFigureMismatches(db: ADb, nowMs = Date.now()): Promise<FigureMismatch[]> {
  const presence = await storedPeerPresence(db, nowMs);
  if (presence.peerOnline !== true) return [];
  const ownPending = await ownPendingCount(db);
  const peerPending = Number(await setting(db, PEER_OWING_KEYS.pending) ?? 0);
  // Pending work explains a difference only while it is moving. The banner used to go silent for as long as anything was
  // pending, so a pass that re-sent the same rows for six hours silenced the one warning that said the two devices
  // disagree. When the pending state has not changed for ten minutes, the difference is not on its way anywhere: speak.
  if (ownPending !== 0 || peerPending !== 0) {
    const sig = `${ownPending}:${peerPending}`;
    const seen = await setting(db, MISMATCH_PENDING_SIG_KEY);
    const since = Number(await setting(db, MISMATCH_PENDING_SINCE_KEY) ?? 0);
    if (seen !== sig || !since) {
      await putSetting(db, MISMATCH_PENDING_SIG_KEY, sig).catch(() => undefined);
      await putSetting(db, MISMATCH_PENDING_SINCE_KEY, String(nowMs)).catch(() => undefined);
      return [];
    }
    if (nowMs - since < PENDING_STUCK_MS) return [];
  }
  let own: HeadlineFigures | null = null, peer: HeadlineFigures | null = null;
  try { own = JSON.parse((await setting(db, OWN_FIGURES_KEY)) ?? '') as HeadlineFigures; } catch { /* older build or no local figures */ }
  try { peer = JSON.parse((await setting(db, PEER_FIGURES_KEY)) ?? '') as HeadlineFigures; } catch { /* older peer */ }
  if (!own || !peer) return [];
  return (Object.keys(FIGURE_LABELS) as Array<keyof HeadlineFigures>).flatMap((key) => {
    const a = Math.round(own![key] * 100) / 100, b = Math.round(peer![key] * 100) / 100;
    return a === b ? [] : [{ key, label: FIGURE_LABELS[key], own: a, peer: b }];
  });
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
  await recordPeerHeartbeat(db, info.pending, seenAt);
  await putSetting(db, PEER_LAST_EXCHANGE_KEY, info.lastExchangeAt ?? '');
  await putSetting(db, BACKUP_KEYS.peerClaimDay, info.backupClaimDay ?? '');
  await putSetting(db, BACKUP_KEYS.peerClaimAt, info.backupClaimAt ?? '');
  await putSetting(db, BACKUP_KEYS.peerDoneDay, info.backupDoneDay ?? '');
  await putSetting(db, BACKUP_KEYS.peerDoneAt, info.backupDoneAt ?? '');
  await putSetting(db, PEER_OWING_KEYS.digest, info.owingDigest ?? '');
  await putSetting(db, PEER_OWING_KEYS.count, String(info.owingCount ?? 0));
  await putSetting(db, PEER_OWING_KEYS.total, String(info.owingTotal ?? 0));
  await putSetting(db, PEER_RECONCILE_KEY, info.reconcileState ?? '');
  await putSetting(db, PEER_SYNC_VERSION_KEY, String(info.syncVersion ?? 0));
  if (info.figures && info.figuresAt && info.figuresAt === info.at) await putSetting(db, PEER_FIGURES_KEY, JSON.stringify(info.figures));
  else await putSetting(db, PEER_FIGURES_KEY, '');
  const after = peerPresence(seenAt, nowMs);
  if (before.peerOnline === false && after.peerOnline === true) {
    await putSetting(db, PROGRESS_AT_KEY, new Date(nowMs).toISOString());
  }
  return after;
}
