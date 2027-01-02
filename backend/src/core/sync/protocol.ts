/**
 * Protocol 2: who may write, how a new phone is paired, and how it receives the whole shop.
 *
 * The model, in plain terms:
 *  - The shop account (Google) names the shop. It can claim the shop once and recover it with the recovery code.
 *    It cannot write shop data.
 *  - Each installation has its own anonymous Firebase identity. The control record (shops/{shop}/control/state)
 *    names the ONE computer identity and the ONE phone identity allowed to write, with their journal instances
 *    and a generation that increments whenever authorisation changes. The Firestore rules enforce exactly that:
 *    an old installation, however it presents itself, is rejected by the rules, not by politeness.
 *  - Pairing needs a proof only the owner holds at that moment: a short-lived code shown on the computer and
 *    typed on the phone. The computer verifies it (hash, expiry, single use, attempt limit) and only then writes
 *    the phone's identity into the control record. Steady-state sync has no pairing steps.
 *  - First transfer: the computer stages a coherent snapshot at a journal cutoff (post-cutoff edits cannot leak
 *    in), publishes it in chunks with a manifest (per-table counts + canonical digests) written last, and the
 *    phone — read-only until then — applies chunk by chunk (interrupt/resume without duplication), verifies
 *    records, values, references and derived sums record by record, acks, and only then lifts the lock and takes
 *    post-cutoff changes. The phone's seed rows never publish and never overwrite the computer's data.
 *  - Recovery: a formatted computer signs in as the shop, presents the offline recovery code, and the rules
 *    themselves verify it against the stored hash while rotating authority to the new identity and fencing the
 *    old computer and phone. The presented code is burnt in the same write (the hash rotates), so the copy that
 *    lands in the document is worthless to anyone who reads it later.
 *
 * No Cloud Functions anywhere: identities + rules only, sized for the Spark plan (chunked snapshot, pruned queue).
 */
import crypto from 'node:crypto';
import type { ADb } from '../database/adb';
import { txFor } from '../database/adb';
import { PEER_HELD_KEY, withJournalPaused, TRAPPED_MAX_TRIES, TRAPPED_TRIES_PREFIX } from '../database/changeLog';
import {
  DERIVED, MERGE_ORDER, POLYMORPHIC, canonicalRow, digestCanonical, digestDatabase, foreignKeys, referenceFailures,
  type MergeTable, type Row, type TableDigest,
} from './canonical';
import { applyMergeBundle, snapshotOf } from './merge';
import { attachRefUids } from './refUids';
import { ensureInstance } from './instance';
import { createHash } from 'node:crypto';
import { sha256Hex } from './sha256';
import type { FirestoreClient, FsDoc } from './firestoreClient';
import { peerLastExchangeAt, sharedLastExchangeAt, peerSyncVersion, recordHeartbeat, storedBackupCoordination, storedPeerPresence, storedReconcileStatus } from './presence';
import { CHUNK_MAX_STORED_BYTES, CHUNK_PLAIN_TARGET_BYTES, CHUNK_RAW_TARGET_BYTES, SYNC_WIRE_VERSION, decodeChunkBody, encodeChunkBody, utf8Bytes } from './quota';
import type { BackupCoordinationState } from './backupCoordination';
import { PEER_OWING_KEYS, syncDigest } from './compare';

export type DeviceRole = 'pc' | 'android';
export type PhoneState = 'none' | 'pairing' | 'bootstrapping' | 'verified';
export type BootstrapState = 'unpaired' | 'pairing' | 'bootstrapping' | 'verifying' | 'verified' | 'verify-failed' | 'fenced';

export interface ControlState {
  protocol: number;
  generation: number;
  pcUid: string;
  pcInstance: string;
  phoneUid: string;
  phoneInstance: string;
  phoneState: PhoneState;
  pairingCodeHash: string;
  pairingExpiresAt: string;
  recoveryHash: string;
  updatedAt: string;
}

export interface BootstrapStatus {
  state: BootstrapState;
  generation: number;
  detail: string | null;
  chunksDone: number;
  chunksTotal: number;
  /** peer heartbeat last seen (server-stamped); progress activity is NOT presence */
  peerLastSeenAt?: string | null;
  /** true = peer heartbeat fresh, false = expired (peer closed/offline), null = never seen */
  peerOnline?: boolean | null;
  /** last successful actual exchange/ack with peer; attempts never advance it */
  lastExchangeAt?: string | null;
  /** the one time both devices show: the later of this device's last exchange and the peer's */
  sharedLastExchangeAt?: string | null;
  /** the PEER's own last successful exchange, from its presence document: with lastExchangeAt this makes one shared
   *  number both screens can show, instead of two local ones that never agree */
  peerLastExchangeAt?: string | null;
  /** transfer waiting on an offline peer: paused, not sending; resumes by itself on return */
  transferPaused?: boolean;
  reconciling?: boolean;
  reconcileState?: string | null;
  /** Why it is in that state — «mismatch-waiting:30m», «publish-failed» — so the card can say it. */
  reconcileReason?: string | null;
  /** daily-backup coordination: who claimed/finished today's one copy */
  backup?: BackupCoordinationState;
  /** computer only: the pairing code currently on screen, while it is valid */
  pairingCode: string | null;
  pairingExpiresAt: string | null;
  /** shown once after claim/recovery, until the owner confirms he wrote it down */
  recoveryCodeOnce: string | null;
  /** phone-confirmed received sections (meta/progress): identical to the phone's card */
  sections: BootstrapSectionProgress[];
  /** transfer in flight but the phone confirmed no progress for over 90s */
  stalled: boolean;
}

const quote = (s: string): string => `"${s.replace(/"/g, '""')}"`;
const nowIso = (): string => new Date().toISOString();

const setting = async (db: ADb, key: string): Promise<string | null> =>
  (await db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', key))?.value ?? null;
const putSetting = async (db: ADb, key: string, value: string): Promise<void> => {
  await db.run(`INSERT INTO settings (key, value) VALUES (?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`, key, value);
};
const dropSetting = async (db: ADb, key: string): Promise<void> => { await db.run('DELETE FROM settings WHERE key = ?', key); };

export const LAST_EXCHANGE_KEY = 'sync_last_exchange_at';
export async function recordLastExchange(db: ADb, at: string = nowIso()): Promise<void> { await putSetting(db, LAST_EXCHANGE_KEY, at); }

/**
 * A delivery is not an exchange. The live listener applies the peer's documents without this device writing anything,
 * and until now it stamped the same «last successful sync» mark an exchange does — so a computer whose every write was
 * being refused still showed a green, recent sync time (1 Jan, 15:16). Kept apart, so the card can say which happened.
 */
export const LAST_DELIVERY_KEY = 'sync_last_delivery_at';
export async function recordLastDelivery(db: ADb, at: string = nowIso()): Promise<void> { await putSetting(db, LAST_DELIVERY_KEY, at); }
export async function lastExchangeAt(db: ADb): Promise<string | null> { return setting(db, LAST_EXCHANGE_KEY); }
export async function linkedShopId(db: ADb): Promise<string | null> {
  return await setting(db, 'sync_shop_id');
}
export async function linkShop(db: ADb, shopId: string): Promise<void> {
  await putSetting(db, 'sync_shop_id', shopId);
  await db.run('UPDATE sync_bootstrap SET shop_id = ?, at = ? WHERE id = 1', shopId, nowIso());
}

interface LocalRow {
  state: BootstrapState; generation: number; shop_id: string | null; device_uid: string | null;
  peer_uid: string | null; peer_instance: string | null; cutoff_seq: number | null;
  manifest_digest: string | null; detail: string | null;
}
export async function localBootstrap(db: ADb): Promise<LocalRow> {
  const row = await db.get<LocalRow>('SELECT state, generation, shop_id, device_uid, peer_uid, peer_instance, cutoff_seq, manifest_digest, detail FROM sync_bootstrap WHERE id = 1');
  return row ?? { state: 'unpaired', generation: 0, shop_id: null, device_uid: null, peer_uid: null, peer_instance: null, cutoff_seq: null, manifest_digest: null, detail: null };
}
async function setLocal(db: ADb, patch: Partial<LocalRow>): Promise<void> {
  const cols = Object.keys(patch);
  if (!cols.length) return;
  await db.run(`UPDATE sync_bootstrap SET ${cols.map((c) => `${c} = ?`).join(', ')}, at = ? WHERE id = 1`,
    ...cols.map((c) => (patch as Record<string, unknown>)[c] as never), nowIso());
}

export interface BootstrapSection { key: string; label: string; tables: MergeTable[] }
/** Visible-first transfer sections (owner direction, parity with Android v78): home figures first,
 * then inventory/parts, customers, repairs, suppliers. FK-safe parent-before-child order. */
export const BOOTSTRAP_SECTIONS: BootstrapSection[] = [
  { key: 'home', label: 'الرئيسية والدرج والأرباح', tables: ['shop_profile', 'capital_transactions', 'profit_transactions'] },
  { key: 'inventory', label: 'المخزون وقطع الغيار', tables: ['categories', 'device_models', 'items', 'item_compatible_models', 'stock_movements'] },
  { key: 'customers', label: 'العملاء', tables: ['customers'] },
  { key: 'repairs', label: 'الصيانة', tables: ['repairs', 'repair_items', 'repair_payments', 'repair_status_history'] },
  { key: 'suppliers', label: 'الموردين', tables: ['suppliers', 'supplier_purchases', 'supplier_returns', 'supplier_payments', 'supplier_payment_allocations'] },
];
const SECTION_OF = new Map<MergeTable, number>(
  BOOTSTRAP_SECTIONS.flatMap((sec, i) => sec.tables.map((t) => [t, i] as [MergeTable, number])));
export type BootstrapSectionState = 'done' | 'current' | 'pending';
export interface BootstrapSectionProgress { key: string; label: string; state: BootstrapSectionState }
const SECTIONS_KEY = 'sync_bootstrap_sections';
const CHUNKS_DONE_KEY = 'sync_bootstrap_chunks_done';
async function storedSectionProgress(db: ADb): Promise<BootstrapSectionProgress[]> {
  try {
    const raw = await setting(db, SECTIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as BootstrapSectionProgress[];
    return Array.isArray(parsed) ? parsed.filter((x) => x && typeof x.key === 'string') : [];
  } catch { return []; }
}

/** One sync operation at a time on this device (shared with the Android copy): an exchange
 * tick must never interleave with a state-changing sync operation. */
let syncOperation: Promise<unknown> = Promise.resolve();
export function withSyncOperationLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = syncOperation.then(fn, fn);
  syncOperation = run.catch(() => undefined);
  return run;
}

/**
 * Single-flight coalescing for exchange ticks: one run in flight, at most
 * ONE queued rerun shared by every caller who arrives during it. The old
 * unbounded FIFO let 5s ticks stack behind a slow exchange and then run
 * back-to-back forever, burning quota (presence/ack/control/changes reads
 * per queued tick) long after the work was done.
 */
const coalescedFlights = new Map<string, { current: Promise<unknown>; queued: Promise<unknown> | null }>();
export function withCoalescedSyncOperation<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const flight = coalescedFlights.get(key);
  if (!flight) {
    const current = withSyncOperationLock(fn);
    const entry = { current: current as Promise<unknown>, queued: null as Promise<unknown> | null };
    coalescedFlights.set(key, entry);
    void current.catch(() => undefined).finally(() => {
      if (coalescedFlights.get(key) === entry && !entry.queued) coalescedFlights.delete(key);
    });
    return current;
  }
  if (!flight.queued) {
    const queued = flight.current.catch(() => undefined).then(() => {
      flight.queued = null;
      const next = withSyncOperationLock(fn);
      flight.current = next as Promise<unknown>;
      void next.catch(() => undefined).finally(() => {
        if (coalescedFlights.get(key) === flight && !flight.queued) coalescedFlights.delete(key);
      });
      return next;
    });
    flight.queued = queued as Promise<unknown>;
  }
  return flight.queued as Promise<T>;
}

export async function bootstrapStatus(db: ADb, role: DeviceRole): Promise<BootstrapStatus> {
  const local = await localBootstrap(db);
  const appliedChunks = local.generation
    ? (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_bootstrap_chunk WHERE generation = ?', local.generation))?.n ?? 0
    : 0;
  // One source of truth (owner requirement): on the computer chunksDone is what the
  // PHONE confirmed it received (bootstrap/{gen}/meta/progress, mirrored by
  // refreshPhoneProgress), never staged/uploaded counts — those ran ahead of the phone
  // because the manifest is written last.
  const chunksDone = role === 'pc'
    ? Number(await setting(db, CHUNKS_DONE_KEY) ?? 0) || 0
    : appliedChunks;
  const progressAt = await setting(db, 'sync_bootstrap_progress_at');
  const chunksTotal = Number(await setting(db, 'sync_bootstrap_chunks_total') ?? 0) || 0;
  const presence = await storedPeerPresence(db).catch(() => ({ peerOnline: null, peerLastSeenAt: null }));
  // Phone heartbeat expired mid-transfer: the send is paused waiting for the
  // phone, not running. It resumes by itself when the phone reopens.
  const transferPaused = presence.peerOnline === false && (
    local.state === 'pairing'
    || (role === 'pc' && local.state === 'bootstrapping')
    || (local.state === 'bootstrapping' && (chunksTotal === 0
      || ['waiting-manifest', 'waiting-chunk', 'retry-requested', 'awaiting-approval'].includes(local.detail ?? '')))
    || local.state === 'verify-failed');
  const stalled = !transferPaused && presence.peerOnline !== false
    && (local.state === 'bootstrapping' || local.state === 'verifying')
    && !!progressAt && Date.now() - Date.parse(progressAt) > 90_000;
  const pairingCode = role === 'pc' ? await setting(db, 'sync_pairing_code') : null;
  const pairingExpiresAt = role === 'pc' ? await setting(db, 'sync_pairing_expires') : null;
  const valid = pairingCode && pairingExpiresAt && pairingExpiresAt > nowIso();
  // One number both screens can show: his requirement «وقت واحد لآخر تبادل ناجح على الجهازين».
  // Each side reads the other's copy off the presence document it already writes, so no extra write and no extra quota.
  const ownExchangeAt = await lastExchangeAt(db);
  const peerExchangeAt = await peerLastExchangeAt(db).catch(() => null);
  return {
    state: local.state, generation: local.generation, detail: local.detail,
    chunksDone, chunksTotal, stalled, peerLastSeenAt: presence.peerLastSeenAt,
    peerLastExchangeAt: peerExchangeAt,
    peerOnline: presence.peerOnline, transferPaused, lastExchangeAt: ownExchangeAt,
    sharedLastExchangeAt: sharedLastExchangeAt(ownExchangeAt, peerExchangeAt),
    ...(await storedReconcileStatus(db, role).catch(() => ({ reconciling: false, reconcileState: null, reconcileReason: null }))),
    backup: await storedBackupCoordination(db).catch(() => undefined),
    pairingCode: valid ? pairingCode : null,
    pairingExpiresAt: valid ? pairingExpiresAt : null,
    recoveryCodeOnce: await setting(db, 'sync_recovery_once'),
    sections: await storedSectionProgress(db),
  };
}

/**
 * A transfer the phone has already finished must not pin the computer in «bootstrapping» for ever.
 *
 * The phone marks the pairing verified in the control record the moment it applies the snapshot, and the computer's ack
 * document may be swept by its own prune before the computer reads it. When the control record says the phone is verified
 * at this generation, the transfer is done from the phone's side: the computer adopts it instead of waiting for an ack that
 * will never be written again. Without this, a stranded «bootstrapping» also stops the reconcile pass (it only runs on a
 * verified device) and makes every exchange take the transfer path, which moves nothing.
 */
export async function adoptVerifiedBootstrap(db: ADb, pcClient: FirestoreClient): Promise<boolean> {
  const local = await localBootstrap(db);
  if (local.state !== 'bootstrapping' && local.state !== 'verifying') return false;
  const control = await readControl(pcClient).catch(() => null);
  if (!control || control.phoneState !== 'verified') return false;
  if (Number(control.generation) !== Number(local.generation)) return false;
  await setLocal(db, { state: 'verified', detail: null });
  // No transfer is running any more, so the per-section bar must go with it: it was the phone's download progress mirrored
  // onto this device, and left behind it says «الرئيسية والدرج والأرباح — جارٍ الآن» for ever while the phone's own screen
  // says every section finished. Two screens disagreeing about reality is worse than one bar that is simply absent.
  await dropSetting(db, SECTIONS_KEY).catch(() => undefined);
  await putSetting(db, CHUNKS_DONE_KEY, '0').catch(() => undefined);
  await dropSetting(db, 'sync_bootstrap_chunks_total').catch(() => undefined);
  return true;
}

/** The owner wrote the recovery code down: stop showing it. */

/** Phone clean-retry request: discard was phone-side; PC increments generation and
 *  republishes a fresh snapshot for the same authorised phone (no code). Idempotent by nonce. */
/**
 * The phone asks for a fresh snapshot: "my copy of what you published does not reproduce your own digest".
 *
 * The computer already had the handler (handleBootstrapRetryRequest) and the rule already lets the phone write this
 * document - `bootstrap/{generation}/meta/{docId}` is `isPhone() && generation == control.generation && phoneUid ==
 * request.auth.uid`. What was missing was the line that asks: a phone stuck in verify-failed kept re-fetching the same
 * section in its own database, invisible to the computer, which went on waiting for an ack that could never come. One
 * request per generation, so a section that is genuinely broken cannot spin the generation forward every pass.
 */
export async function requestBootstrapRetry(
  db: ADb, client: FirestoreClient, generation: number, phoneUid: string,
): Promise<boolean> {
  if (process.env.FM_RETRY_DEBUG) console.log('RETRY-ENTER', generation, JSON.stringify(phoneUid));
  if (!generation || !phoneUid) return false;
  const key = 'sync_bootstrap_retry_requested_generation';
  const asked = (await setting(db, key).catch(() => null)) ?? '';
  if (asked === String(generation)) return false;
  // A bound per TRANSFER, not per generation: the computer answers by moving to a new generation, so a per-generation
  // guard does not stop a section that will never reproduce - it only paces it, one ask per generation, for ever.
  // Two asks is enough for a genuinely broken transfer to be republished once; after that the phone stops asking and
  // the state stays visible in its own log instead of walking the generation forward all night.
  const asks = Number((await setting(db, 'sync_bootstrap_retry_asks').catch(() => null)) ?? '0') || 0;
  if (asks >= 2) return false;
  const nonce = crypto.randomBytes(12).toString('hex');
  await client.patchDoc(`bootstrap/${generation}/meta/retry-request`, {
    generation, phoneUid, nonce, at: nowIso(),
  });
  await putSetting(db, key, String(generation));
  await putSetting(db, 'sync_bootstrap_retry_asks', String(asks + 1));
  return true;
}

export async function handleBootstrapRetryRequest(db: ADb, pcClient: FirestoreClient): Promise<boolean> {
  const control = await readControl(pcClient);
  if (!control || control.phoneState !== 'bootstrapping' || !control.phoneUid) return false;
  const doc = await pcClient.getDoc(`bootstrap/${control.generation}/meta/retry-request`).catch(() => null);
  if (!doc || Number(doc.fields.generation ?? 0) !== control.generation
    || String(doc.fields.phoneUid ?? '') !== control.phoneUid) return false;
  const nonce = String(doc.fields.nonce ?? '');
  if (!nonce || (await setting(db, 'sync_bootstrap_retry_handled_nonce')) === nonce) return false;
  await putSetting(db, 'sync_bootstrap_retry_handled_nonce', nonce);
  const generation = control.generation + 1;
  await writeControl(pcClient, { ...control, generation, phoneState: 'bootstrapping' });
  await setLocal(db, { state: 'bootstrapping', generation, detail: null });
  await putSetting(db, CHUNKS_DONE_KEY, '0');
  await putSetting(db, 'sync_bootstrap_chunks_total', '0');
  await dropSetting(db, SECTIONS_KEY);
  await putSetting(db, 'sync_bootstrap_progress_at', nowIso());
  await publishBootstrap(db, pcClient, generation, control.phoneInstance);
  return true;
}

export async function confirmRecoverySaved(db: ADb): Promise<void> {
  await dropSetting(db, 'sync_recovery_once');
}

function randomCode(groups: number, groupLen: number): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // no look-alikes: it is copied by hand, offline
  const bytes = new Uint8Array(groups * groupLen);
  globalThis.crypto.getRandomValues(bytes);
  const chars = [...bytes].map((b) => alphabet[b % alphabet.length]);
  return Array.from({ length: groups }, (_, i) => chars.slice(i * groupLen, (i + 1) * groupLen).join('')).join('-');
}
const normaliseRecovery = (code: string): string => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

export async function readControl(client: FirestoreClient): Promise<ControlState | null> {
  const doc = await client.getDoc('control/state');
  if (!doc) return null;
  const f = doc.fields;
  return {
    protocol: Number(f.protocol ?? 0), generation: Number(f.generation ?? 0),
    pcUid: String(f.pcUid ?? ''), pcInstance: String(f.pcInstance ?? ''),
    phoneUid: String(f.phoneUid ?? ''), phoneInstance: String(f.phoneInstance ?? ''),
    phoneState: (String(f.phoneState ?? 'none') as PhoneState),
    pairingCodeHash: String(f.pairingCodeHash ?? ''), pairingExpiresAt: String(f.pairingExpiresAt ?? ''),
    recoveryHash: String(f.recoveryHash ?? ''), updatedAt: String(f.updatedAt ?? ''),
  };
}

export async function writeControl(client: FirestoreClient, control: ControlState, recoveryProof = ''): Promise<void> {
  await client.patchDoc('control/state', {
    protocol: control.protocol, generation: control.generation,
    pcUid: control.pcUid, pcInstance: control.pcInstance,
    phoneUid: control.phoneUid, phoneInstance: control.phoneInstance, phoneState: control.phoneState,
    pairingCodeHash: control.pairingCodeHash, pairingExpiresAt: control.pairingExpiresAt,
    recoveryHash: control.recoveryHash, recoveryProof, updatedAt: nowIso(),
  });
}

/**
 * The computer claims the shop (first link), or recognises itself in an existing control record. `shopClient`
 * speaks as the Google account; `deviceUid` is this installation's identity. If another computer identity holds
 * the shop, this device is fenced until the owner recovers with the offline code.
 */
export async function claimShop(
  db: ADb, shopClient: FirestoreClient, deviceUid: string,
): Promise<{ state: BootstrapState; generation: number; recoveryCodeOnce: string | null }> {
  const instance = await ensureInstance(db);
  const existing = await readControl(shopClient);
  if (!existing) {
    const recoveryCode = randomCode(4, 4);
    const control: ControlState = {
      protocol: 2, generation: 1, pcUid: deviceUid, pcInstance: instance,
      phoneUid: '', phoneInstance: '', phoneState: 'none',
      pairingCodeHash: '', pairingExpiresAt: '',
      recoveryHash: sha256Hex(normaliseRecovery(recoveryCode)), updatedAt: nowIso(),
    };
    await writeControl(shopClient, control);
    await putSetting(db, 'sync_recovery_once', recoveryCode);
    await setLocal(db, { state: 'verified', generation: 1, device_uid: deviceUid, peer_uid: null, peer_instance: null, detail: null });
    return { state: 'verified', generation: 1, recoveryCodeOnce: recoveryCode };
  }
  if (existing.pcUid === deviceUid) {
    // our own shop. A rotated journal instance (after a restore) is handled in the exchange, where the computer
    // identity itself writes the new epoch into the control record.
    await setLocal(db, {
      state: 'verified', generation: existing.generation, device_uid: deviceUid,
      peer_uid: existing.phoneUid || null, peer_instance: existing.phoneInstance || null, detail: null,
    });
    return { state: 'verified', generation: existing.generation, recoveryCodeOnce: await setting(db, 'sync_recovery_once') };
  }
  await setLocal(db, { state: 'fenced', generation: existing.generation, device_uid: deviceUid, detail: 'another-computer' });
  return { state: 'fenced', generation: existing.generation, recoveryCodeOnce: null };
}

/**
 * Recovery after a format/reinstall: the shop account plus the offline code rotates authority to this computer.
 * The rules verify the code against the stored hash and require the hash to rotate in the same write, so the
 * presented code is burnt. The old computer and the old phone are fenced; the phone pairs again afterwards.
 */
export async function recoverShop(
  db: ADb, shopClient: FirestoreClient, deviceUid: string, code: string,
): Promise<{ generation: number; recoveryCodeOnce: string }> {
  const instance = await ensureInstance(db);
  const existing = await readControl(shopClient);
  if (!existing) throw new Error('NO_CONTROL_RECORD');
  const recoveryCode = randomCode(4, 4);
  const control: ControlState = {
    protocol: 2, generation: existing.generation + 1, pcUid: deviceUid, pcInstance: instance,
    phoneUid: '', phoneInstance: '', phoneState: 'none',
    pairingCodeHash: '', pairingExpiresAt: '',
    recoveryHash: sha256Hex(normaliseRecovery(recoveryCode)), updatedAt: nowIso(),
  };
  await writeControl(shopClient, control, normaliseRecovery(code));
  await putSetting(db, 'sync_recovery_once', recoveryCode);
  await setLocal(db, {
    state: 'verified', generation: control.generation, device_uid: deviceUid,
    peer_uid: null, peer_instance: null, detail: null,
  });
  return { generation: control.generation, recoveryCodeOnce: recoveryCode };
}

export const PAIRING_CODE_TTL_MS = 10 * 60_000;
export const PAIRING_MAX_ATTEMPTS = 5;

/**
 * The computer opens a pairing window: a fresh code on screen, the old phone fenced immediately. Re-pairing is
 * therefore also how a lost phone is cut off — the moment the code is shown, the old identity stops writing.
 */
export async function startPairing(db: ADb, pcClient: FirestoreClient): Promise<{ code: string; expiresAt: string }> {
  const control = await readControl(pcClient);
  if (!control) throw new Error('NO_CONTROL_RECORD');
  const bytes = new Uint8Array(4);
  globalThis.crypto.getRandomValues(bytes);
  const code = String((bytes[0]! * 65536 + bytes[1]! * 256 + bytes[2]!) % 1_000_000).padStart(6, '0');
  const expiresAt = new Date(Date.now() + PAIRING_CODE_TTL_MS).toISOString();
  await writeControl(pcClient, {
    ...control, phoneUid: '', phoneInstance: '', phoneState: 'pairing',
    pairingCodeHash: sha256Hex(code), pairingExpiresAt: expiresAt,
  });
  await putSetting(db, 'sync_pairing_code', code);
  await putSetting(db, 'sync_pairing_expires', expiresAt);
  await putSetting(db, 'sync_pairing_attempts', '0');
  await dropSetting(db, SECTIONS_KEY); await dropSetting(db, CHUNKS_DONE_KEY);
  await dropSetting(db, 'sync_bootstrap_chunks_total');
  await setLocal(db, { state: 'pairing', peer_uid: null, peer_instance: null, detail: null });
  return { code, expiresAt };
}

/** The phone presents the code from the computer's screen. Approval is the computer's write, never the phone's. */
export async function submitPairingRequest(
  db: ADb, phoneClient: FirestoreClient, phoneUid: string, code: string,
): Promise<void> {
  const instance = await ensureInstance(db);
  await phoneClient.patchDoc(`pairingRequests/${phoneUid}`, {
    code: code.trim(), instance, device: 'android', at: nowIso(), state: 'pending', approvedGeneration: 0,
  });
  await setLocal(db, { state: 'pairing', device_uid: phoneUid, detail: null });
}

/** Has the computer approved this phone yet? Polls the phone's own request document. */
export async function pollPairingApproval(db: ADb, phoneClient: FirestoreClient, phoneUid: string): Promise<boolean> {
  const doc = await phoneClient.getDoc(`pairingRequests/${phoneUid}`);
  const generation = Number(doc?.fields.approvedGeneration ?? 0);
  if (doc?.fields.state === 'approved' && generation > 0) {
    await setLocal(db, { state: 'bootstrapping', generation, detail: null });
    return true;
  }
  if (doc?.fields.state === 'rejected') {
    await setLocal(db, { state: 'pairing', detail: 'pairing-rejected' });
  }
  return false;
}

/**
 * The computer's side of pairing, run inside its normal exchange tick: look for a pending request, verify the
 * code (hash, expiry, single use, attempt limit), authorise exactly that phone identity, then stage and publish
 * the snapshot. Returns what happened so the card can say it.
 */
export async function approvePairingIfAny(
  db: ADb, pcClient: FirestoreClient,
): Promise<'none' | 'approved' | 'rejected' | 'expired'> {
  const control = await readControl(pcClient);
  if (!control || control.phoneState !== 'pairing' || !control.pairingCodeHash) return 'none';
  if (control.pairingExpiresAt <= nowIso()) {
    await writeControl(pcClient, { ...control, pairingCodeHash: '', pairingExpiresAt: '', phoneState: 'none' });
    await dropSetting(db, 'sync_pairing_code');
    await setLocal(db, { state: 'verified', detail: 'pairing-expired' });
    return 'expired';
  }
  const requests = await pcClient.listDocs('pairingRequests').catch(() => []);
  const pending = requests.filter((r) => r.fields.state === 'pending');
  if (!pending.length) return 'none';
  let attempts = Number(await setting(db, 'sync_pairing_attempts') ?? 0) || 0;
  for (const request of pending) {
    const code = String(request.fields.code ?? '');
    if (sha256Hex(code) !== control.pairingCodeHash) {
      attempts += 1;
      await putSetting(db, 'sync_pairing_attempts', String(attempts));
      await pcClient.patchDoc(`pairingRequests/${request.id}`, { state: 'rejected' }).catch(() => undefined);
      if (attempts >= PAIRING_MAX_ATTEMPTS) {
        // the window closes: guessing stops here, the owner shows a fresh code when he is ready
        await writeControl(pcClient, { ...control, pairingCodeHash: '', pairingExpiresAt: '', phoneState: 'none' });
        await dropSetting(db, 'sync_pairing_code');
        await setLocal(db, { state: 'verified', detail: 'pairing-attempts' });
      }
      continue;
    }
    const generation = control.generation + 1;
    const phoneUid = request.id;
    const phoneInstance = String(request.fields.instance ?? '');
    await writeControl(pcClient, {
      ...control, generation, phoneUid, phoneInstance, phoneState: 'bootstrapping',
      pairingCodeHash: '', pairingExpiresAt: '',
    });
    await dropSetting(db, 'sync_pairing_code');
    await pcClient.patchDoc(`pairingRequests/${phoneUid}`, { state: 'approved', approvedGeneration: generation });
    await setLocal(db, { state: 'bootstrapping', generation, peer_uid: phoneUid, peer_instance: phoneInstance, detail: null });
    await publishBootstrap(db, pcClient, generation, phoneInstance);
    return 'approved';
  }
  return 'rejected';
}


export interface BootstrapManifest {
  generation: number;
  cutoffSeq: number;
  pcInstance: string;
  phoneInstance: string;
  ready: boolean;
  createdAt: string;
  chunks: Array<{ id: string; digest: string; rows: number; sections?: string[]; encoding?: string }>;
  tables: Record<string, TableDigest>;
}

/**
 * Stage the snapshot at a journal cutoff, then publish chunks and finally the manifest. Staging is the coherence
 * guarantee: rows are copied exactly as they stand at the cutoff into local staging, so an edit made while chunks
 * upload travels later as an ordinary post-cutoff change and cannot leak into the snapshot. The computer's shop
 * rows are only read, never written.
 */

/**
 * The same digest as digestCanonical, over lines that were already stringified (so no row objects are held), hashed in
 * chunks that yield: joining 45,000 lines and hashing 25 MB in one go was a 380 ms freeze on his database.
 */
async function digestLines(lines: string[]): Promise<string> {
  const sorted = [...lines].sort();
  const hash = createHash('sha256');
  const step = 5000;
  for (let i = 0; i < sorted.length; i += step) {
    const part = sorted.slice(i, i + step).join('\n');
    hash.update(i + step < sorted.length ? `${part}\n` : part);
    if (i + step < sorted.length) await breathe();
  }
  return hash.digest('hex');
}

/** Lets the event loop breathe: this backend shares its only thread with the window it serves. */
/**
 * Yields to the event loop. `setImmediate` is a Node global and does NOT exist in the Android WebView, where this code
 * runs: the drain threw «setImmediate is not defined» on his phone and the queue it was draining stopped moving — which
 * is what held 25 rows and blocked every reconcile pass behind them for a day. `setTimeout(…, 0)` is a macrotask in both.
 */
const breathe = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
/**
 * Set when the program is closing. A staging pass that is only half done is safe to abandon: staging is generation-scoped
 * and the manifest is written last, so the next publish starts clean. Without this the app could not close until a full
 * snapshot of the shop had been written.
 */
let publishInterrupted = false;
export function interruptBootstrapPublish(): void { publishInterrupted = true; }
/**
 * Build the snapshot the phone receives: every synced row in canonical form, staged, digested, packed and published.
 *
 * The staging touches every row of the shop, and it used to run inside ONE transaction. On his database that is seconds of
 * a frozen window — measured 3.6 s of staging plus 3.1 s of digest over 184,000 rows, inside the only thread that serves
 * the screen — which is the «Not Responding» he sees every few minutes. It now runs in pages with a yield to the event
 * loop between them, and it can be interrupted when the program closes. A half-done stage is safe: staging is
 * generation-scoped, the manifest is written last, and an interrupted publish is simply redone.
 */
export async function publishBootstrap(
  db: ADb, pcClient: FirestoreClient, generation: number, phoneInstance: string,
): Promise<BootstrapManifest> {
  const pcInstance = await ensureInstance(db);
  const cutoff = (await db.get<{ seq: number | null }>('SELECT MAX(seq) AS seq FROM change_log'))?.seq ?? 0;
  await db.run('DELETE FROM sync_bootstrap_stage WHERE generation = ?', generation);
  const batch = async (sql: string, rows: unknown[][], width: number): Promise<void> => {
    for (let i = 0; i < rows.length; i += 200) {
      const part = rows.slice(i, i + 200);
      await db.run(sql.replace('VALUES ?', `VALUES ${part.map(() => `(${Array(width).fill('?').join(',')})`).join(',')}`),
        ...part.flat());
    }
  };
  // A row that lost its uid (an old wipe dropped the mapping) gets one DERIVED from its own identity in this database,
  // never a fresh random value: the same row must come back with the same uid, or every snapshot would publish it to the
  // other device under a new identity and the movement would be booked again.
  for (const tbl of MERGE_ORDER) {
    // Two index counts before any scan: on a healthy database every row has its uid, and scanning 60,000 rows to discover
    // that was itself a 400 ms block.
    const counts = await db.get<{ rows: number; uids: number }>(
      `SELECT (SELECT COUNT(*) FROM ${quote(tbl)}) AS rows, (SELECT COUNT(*) FROM sync_uid WHERE tbl = ?) AS uids`, tbl);
    if ((counts?.rows ?? 0) === (counts?.uids ?? 0)) { await breathe(); continue; }
    for (;;) {
      const missing = await db.all<{ id: number }>(`SELECT id FROM ${quote(tbl)} t
        WHERE NOT EXISTS (SELECT 1 FROM sync_uid u WHERE u.tbl = ? AND u.local_id = t.id) LIMIT 2000`, tbl);
      if (!missing.length) break;
      await txFor(db).run(async () => {
        for (const row of missing) {
          // Seeded with this device's instance as well as the row's own id: stable for every retry here, and never the
          // same value the other device would derive for its row with the same local id (that would merge two real rows).
          await db.run('INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES (?, ?, ?)',
            tbl, row.id, `l-${sha256Hex(`${pcInstance}:${tbl}:${row.id}`).slice(0, 32)}`);
        }
      });
      await breathe();
      if (publishInterrupted) throw new Error('BOOTSTRAP_INTERRUPTED');
    }
  }
  const uidOf = new Map<string, string>();
  for (const u of await db.all<{ tbl: string; local_id: number; uid: string }>('SELECT tbl, local_id, uid FROM sync_uid')) {
    uidOf.set(`${u.tbl}:${u.local_id}`, u.uid);
  }
  // One short transaction per page: no page holds the database long enough to stop the window answering.
  for (const tbl of MERGE_ORDER) {
    const fks = await foreignKeys(db, tbl);
    const poly = POLYMORPHIC[tbl];
    let lastId = 0;
    for (;;) {
      const rows = await db.all<Row>(`SELECT t.* FROM ${quote(tbl)} t WHERE t.id > ? ORDER BY t.id LIMIT 1000`, lastId);
      if (!rows.length) break;
      lastId = Number(rows[rows.length - 1]!.id);
      const stageRows: unknown[][] = [];
      const baseRows: unknown[][] = [];
      for (const row of rows) {
        row.__uid = uidOf.get(`${tbl}:${Number(row.id)}`) ?? null;
        if (!row.__uid) throw new Error(`row without uid in ${tbl}#${String(row.id)}`);
        const refs: Record<string, string> = {};
        for (const fk of fks) {
          const v = row[fk.column];
          if (typeof v !== 'number') continue;
          const uid = uidOf.get(`${fk.target}:${v}`);
          if (uid) refs[fk.column] = uid;
        }
        if (poly && typeof row.ref_id === 'number') {
          const target = poly.tables[String(row[poly.typeColumn] ?? '')];
          const uid = target ? uidOf.get(`${target}:${row.ref_id}`) : undefined;
          if (uid) refs.ref_id = uid;
        }
        if (Object.keys(refs).length) row.__refs = refs;
        stageRows.push([generation, tbl, String(row.__uid), JSON.stringify(row)]);
        // The staged row is the agreed baseline at the cutoff (see the sync_row upsert below).
        baseRows.push([tbl, Number(row.id), snapshotOf(row, tbl)]);
      }
      await txFor(db).run(async () => {
        await batch('INSERT INTO sync_bootstrap_stage (generation, tbl, uid, row) VALUES ?', stageRows, 4);
        await batch(`INSERT INTO sync_row (tbl, local_id, snapshot) VALUES ?
           ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot, synced_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`, baseRows, 3);
      });
      await breathe();
      if (publishInterrupted) throw new Error('BOOTSTRAP_INTERRUPTED');
    }
  }
  await setLocal(db, { cutoff_seq: cutoff });
  await db.run("UPDATE change_log SET acked_at = COALESCE(acked_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE seq <= ? AND superseded_at IS NULL", cutoff).catch(() => undefined);

  // manifest digests over the STAGED rows, in the same canonical form the phone recomputes after applying. Read back in
  // pages too: parsing and canonicalising 184,000 rows in one go is the same freeze in another coat.
  const tables: Record<string, TableDigest> = {};
  // The staged rows are kept as their JSON text, not as parsed objects: 184,000 live objects made one garbage collection
  // show up as a half-second freeze in the middle of the publish.
  const staged: Array<{ tbl: MergeTable; json: string }> = [];
  for (const tbl of MERGE_ORDER) {
    const fks = await foreignKeys(db, tbl);
    const fkColumns = new Set(fks.map((f) => f.column));
    const dcols = DERIVED[tbl] ?? [];
    // Kept as their JSON lines, never as live objects: the digest sorts lines anyway, and holding 60,000 parsed rows made
    // one garbage collection show up as a half-second freeze.
    const canonical: string[] = [];
    const derived: string[] = [];
    // Paged by uid: (generation, tbl, uid) is the staging table's primary key, so every page is an index seek. Paging by
    // rowid looked tidier and scanned the whole staging table per page, because rowid is not the key of this table.
    let lastUid = '';
    for (;;) {
      const rows = await db.all<{ uid: string; row: string }>(
        'SELECT uid, row FROM sync_bootstrap_stage WHERE generation = ? AND tbl = ? AND uid > ? ORDER BY uid LIMIT 2000',
        generation, tbl, lastUid);
      if (!rows.length) break;
      lastUid = rows[rows.length - 1]!.uid;
      for (const { row: json } of rows) {
        const row = JSON.parse(json) as Row;
        staged.push({ tbl, json });
        const refs = (row.__refs ?? {}) as Record<string, string>;
        canonical.push(JSON.stringify(canonicalRow(tbl, String(row.__uid), row, (column) => refs[column] ?? null, fkColumns)));
        if (dcols.length) {
          const d: Row = { uid: String(row.__uid) };
          for (const c of dcols) d[c] = row[c] ?? null;
          derived.push(JSON.stringify(d));
        }
      }
      await breathe();
    }
    tables[tbl] = { count: canonical.length, digest: await digestLines(canonical), derivedDigest: await digestLines(derived) };
  }

  // pack chunks in visible-first section order, each well under Firestore's 1 MiB document
  // limit; every chunk names its sections so the phone applies in section order and both
  // cards can say what is arriving and what remains, by name
  const ordered = [...staged].sort((a, b) => (SECTION_OF.get(a.tbl) ?? 99) - (SECTION_OF.get(b.tbl) ?? 99));
  const compress = (await peerSyncVersion(db).catch(() => 0)) >= SYNC_WIRE_VERSION;
  const rawTarget = compress ? CHUNK_RAW_TARGET_BYTES : CHUNK_PLAIN_TARGET_BYTES;
  type Packed = { id: string; body: string; digest: string; rows: number; sections: string[]; encoding: string };
  const chunks: Packed[] = [];
  const pack = async (entries: Array<{ tbl: MergeTable; json: string }>): Promise<void> => {
    if (!entries.length) return;
    await breathe();                       // one compression at a time, with the loop free in between
    const raw = `[${entries.map((e) => `{"tbl":${JSON.stringify(e.tbl)},"row":${e.json}}`).join(',')}]`;
    const enc = await encodeChunkBody(raw, compress);
    if (utf8Bytes(enc.body) > CHUNK_MAX_STORED_BYTES && entries.length > 1) {
      const half = Math.ceil(entries.length / 2);
      await pack(entries.slice(0, half)); await pack(entries.slice(half)); return;
    }
    const sections = [...new Set(entries.map((e) => BOOTSTRAP_SECTIONS[SECTION_OF.get(e.tbl) ?? 0]!.key))];
    chunks.push({ id: `c${String(chunks.length).padStart(4, '0')}`, body: enc.body,
      digest: sha256Hex(enc.body), rows: entries.length, sections, encoding: enc.encoding });
  };
  let current: Array<{ tbl: MergeTable; json: string }> = []; let currentBytes = 2;
  let sized = 0;
  for (const entry of ordered) {
    const size = utf8Bytes(entry.json) + entry.tbl.length + 24;
    if (current.length && currentBytes + size > rawTarget) { await pack(current); current = []; currentBytes = 2; }
    current.push(entry); currentBytes += size;
    if (++sized % 1000 === 0) await breathe();
  }
  await pack(current);
  if (!chunks.length) chunks.push({ id: 'c0000', body: '[]', digest: sha256Hex('[]'), rows: 0, sections: [], encoding: '' });

  await putSetting(db, 'sync_bootstrap_chunks_total', String(chunks.length));
  // The bar shows phone-confirmed receipt only; until the phone writes meta/progress
  // it honestly reads 0 received, however much has been uploaded.
  await putSetting(db, CHUNKS_DONE_KEY, '0');
  await dropSetting(db, SECTIONS_KEY);
  for (const chunk of chunks) {
    const sentKey = `sync_chunk_sent:${generation}:${chunk.id}`;
    if (await setting(db, sentKey).catch(() => null) === chunk.digest) continue;
    await pcClient.patchDoc(`bootstrap/${generation}/chunks/${chunk.id}`, {
      generation, index: Number(chunk.id.slice(1)), body: chunk.body, digest: chunk.digest, rows: chunk.rows, encoding: chunk.encoding,
    });
    await putSetting(db, sentKey, chunk.digest).catch(() => undefined);
  }
  const manifest: BootstrapManifest = {
    generation, cutoffSeq: cutoff, pcInstance, phoneInstance, ready: true, createdAt: nowIso(),
    chunks: chunks.map(({ id, digest, rows, sections, encoding }) => ({ id, digest, rows, sections, encoding })), tables,
  };
  // the manifest goes last, ready: a phone that sees it can rely on every chunk already being there
  await pcClient.patchDoc(`bootstrap/${generation}`, {
    generation, cutoffSeq: cutoff, pcInstance, phoneInstance, ready: true, createdAt: manifest.createdAt,
    chunks: JSON.stringify(manifest.chunks), tables: JSON.stringify(tables),
  });
  await putSetting(db, 'sync_bootstrap_chunks_total', String(chunks.length));
  await setLocal(db, { manifest_digest: sha256Hex(JSON.stringify(tables)) });
  return manifest;
}

export async function readManifest(client: FirestoreClient, generation: number, timeoutMs = 30_000): Promise<BootstrapManifest | null> {
  const doc = await client.getDoc(`bootstrap/${generation}`, timeoutMs);
  if (!doc || doc.fields.ready !== true) return null;
  return {
    generation, cutoffSeq: Number(doc.fields.cutoffSeq ?? 0),
    pcInstance: String(doc.fields.pcInstance ?? ''), phoneInstance: String(doc.fields.phoneInstance ?? ''),
    ready: true, createdAt: String(doc.fields.createdAt ?? ''),
    chunks: JSON.parse(String(doc.fields.chunks ?? '[]')) as BootstrapManifest['chunks'],
    tables: JSON.parse(String(doc.fields.tables ?? '{}')) as Record<string, TableDigest>,
  };
}

/** A fresh install holds only seed categories and an empty shop profile. Anything else is the owner's data. */
export async function isSeedOnly(db: ADb): Promise<boolean> {
  for (const tbl of MERGE_ORDER) {
    if (tbl === 'categories' || tbl === 'shop_profile') continue;
    const n = (await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${quote(tbl)}`))?.n ?? 0;
    if (n > 0) return false;
  }
  const custom = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM categories WHERE is_system = 0'))?.n ?? 0;
  if (custom > 0) return false;
  const profile = await db.get<{ name: string; phone: string; address: string }>('SELECT name, phone, address FROM shop_profile WHERE id = 1');
  return !profile || (profile.name === '' && profile.phone === '' && profile.address === '');
}

// Append-only ledger delete triggers (migrations 002-005, 051), parity with Android: a wipe is
// the one legitimate whole-ledger delete, so drop exactly these inside the caller's transaction
// and recreate them verbatim; SQLite DDL is transactional, a failed wipe rolls the drops back.
const LEDGER_DELETE_TRIGGERS = [
  'trg_sm_no_delete', 'trg_spay_no_delete', 'trg_spa_no_delete', 'trg_sret_no_delete',
  'trg_rsh_no_delete', 'trg_ct_no_delete', 'trg_pt_no_delete',
] as const;

export async function wipeSyncedTables(db: ADb): Promise<void> {
  await withJournalPaused(db, async () => {
    const triggers = await db.all<{ name: string; sql: string }>(
      `SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND sql IS NOT NULL AND name IN (${LEDGER_DELETE_TRIGGERS.map(() => '?').join(',')})`,
      ...LEDGER_DELETE_TRIGGERS);
    for (const t of triggers) await db.run(`DROP TRIGGER ${quote(t.name)}`);
    try {
      for (const tbl of [...MERGE_ORDER].reverse()) await db.run(`DELETE FROM ${quote(tbl)}`);
      await db.run('DELETE FROM id_map');
      await db.run('DELETE FROM sync_alias');
      await db.run('DELETE FROM sync_row');
      await db.run('DELETE FROM sync_field_state');
      await db.run('DELETE FROM sync_waiting');
      await db.run('DELETE FROM sync_deferred');
      await db.run(`DELETE FROM sync_uid WHERE tbl IN (${MERGE_ORDER.map(() => '?').join(',')})`, ...MERGE_ORDER);
      // The peer's names for these rows are translations of THIS data: the rows they pointed at are gone, and the
      // snapshot refills the same row numbers with different records. A surviving mapping would resolve a reference
      // to whichever row inherited the number — a payment attached to the wrong supplier.
      await db.run('DELETE FROM sync_uid_peer');
      await db.run("UPDATE change_log SET superseded_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE sent_at IS NULL AND superseded_at IS NULL");
    } finally {
      for (const t of triggers) await db.run(t.sql);
    }
  });
}

const APPLIED_ROWS_KEY = 'sync_bootstrap_applied_rows';
async function snapshotDerivedOnly(db: ADb): Promise<boolean> {
  const markers = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_bootstrap_chunk'))?.n ?? 0;
  return markers > 0;
}

/**
 * Re-fetch one section instead of restarting the transfer. Returns false when the section has already been re-fetched the
 * allowed number of times, so a genuinely broken snapshot still ends in verify-failed with the section named rather than
 * looping for ever. Nothing is deleted but the chunk records for the chunks that carry this table.
 */
export async function refetchSection(db: ADb, generation: number, manifest: BootstrapManifest, tbl: string): Promise<boolean> {
  const key = `sync_bootstrap_refetch_${generation}_${tbl}`;
  const tries = Number(await setting(db, key) ?? 0) || 0;
  if (tries >= 2) return false;
  await putSetting(db, key, String(tries + 1));
  const carriers = manifest.chunks.filter((c) => !c.sections || !c.sections.length || c.sections.includes(tbl));
  await txFor(db).run(async () => {
    for (const c of carriers) await db.run('DELETE FROM sync_bootstrap_chunk WHERE generation = ? AND chunk_id = ?', generation, c.id);
  });
  return true;
}

/**
 * Verification failed on snapshot-derived data (count may match while values/references do
 * not — e.g. chunks mixed across generations): never present it as done and never ask the
 * owner to fix it. Wipe the partial snapshot and restart THIS generation cleanly, bounded
 * to two automatic restarts so a genuinely broken snapshot still surfaces as verify-failed.
 */
async function autoRestartSnapshot(db: ADb, generation: number, detail: string): Promise<boolean> {
  if (!(await snapshotDerivedOnly(db))) return false;
  const key = `sync_bootstrap_auto_restarts_${generation}`;
  const count = Number(await setting(db, key) ?? 0) || 0;
  if (count >= 2) return false;
  await putSetting(db, key, String(count + 1));
  await txFor(db).run(async () => {
    await wipeSyncedTables(db);
    await db.run('DELETE FROM sync_bootstrap_chunk WHERE generation = ?', generation);
    await db.run('DELETE FROM sync_waiting');
    await db.run('DELETE FROM sync_deferred');
  });
  await dropSetting(db, APPLIED_ROWS_KEY);
  await dropSetting(db, SECTIONS_KEY);
  await setLocal(db, { state: 'bootstrapping', detail: `auto-restart:${detail}` });
  return true;
}

export interface BootstrapProgress { state: BootstrapState; detail: string | null; chunksDone: number; chunksTotal: number }

/**
 * Digest-triggered trapped-work recovery (live 19 Dec, 111/0.5.208 still stuck):
 * snapshot recovery only fired after a complete reconcile snapshot staged, but
 * live the snapshot generation could already be consumed/cooldown-held while
 * control stayed bootstrapping/reconciling, so it never fired. The heartbeat
 * digest mismatch itself is sufficient evidence: a verified phone with an
 * empty queue whose supplier/owing digest differs from the computer's
 * re-journals its already-travelled, falsely-acked supplier-money rows.
 * Republishing is idempotent by row uid on the computer (rows it holds
 * dedupe; missing rows land once). Bounded by signature + retry window so a
 * persistent mismatch cannot loop every tick, yet a false ack cannot strand
 * the work forever either.
 */
export async function queueDigestRecovery(db: ADb, nowMs: number = Date.now()): Promise<number> {
  const local = await localBootstrap(db).catch(() => null);
  const publishable = local?.state === 'verified'
    || (local?.state === 'bootstrapping' && /^waiting-(phone|local)-changes$/.test(local.detail ?? ''));
  const everVerified = Number(await setting(db, 'sync_bootstrap_verified_generation') ?? 0) > 0 || publishable;
  if (!everVerified || !publishable) return 0;
  // The gate is "nothing of this phone's own work is still waiting to be published", never "the queue is empty".
  // An entry that was delivered and never applied keeps `pending` above zero for ever (nothing re-sends it), and that
  // is precisely the state this recovery exists for: gating on an empty queue switched the one repair path off exactly
  // when the money was trapped.
  const unpublished = (await db.get<{ n: number }>(
    'SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL AND superseded_at IS NULL').catch(() => null))?.n ?? 0;
  if (unpublished > 0) return 0;
  const peer = await setting(db, PEER_OWING_KEYS.digest);
  if (!peer) return 0;
  const mine = await syncDigest(db).catch(() => '');
  if (!mine || mine === peer) {
    await dropSetting(db, 'sync_digest_recovery_signature').catch(() => undefined);
    await dropSetting(db, 'sync_digest_recovery_at').catch(() => undefined);
    return 0;
  }
  // Acked journal rows plus every live supplier-money row carrying a uid,
  // even with no acked journal entry (superseded / never sent / snapshot
  // origin): digest mismatch is the evidence, uid makes republication
  // idempotent on the peer, and publish sends these full, never partial.
  const journal = await db.all<{ tbl: string; row_id: number; max_seq: number }>(
    `SELECT tbl, row_id, MAX(seq) AS max_seq FROM change_log
      WHERE tbl IN ('suppliers','supplier_purchases','supplier_returns','supplier_payments','supplier_payment_allocations')
        AND sent_at IS NOT NULL AND superseded_at IS NULL
        AND COALESCE(actor,'') NOT IN ('sync-recovery','sync-repair')
      GROUP BY tbl, row_id ORDER BY max_seq DESC LIMIT 200`).catch(() => []);
  const byKey = new Map(journal.map((r) => [`${r.tbl}:${r.row_id}`, r]));
  for (const tbl of ['suppliers', 'supplier_purchases', 'supplier_returns', 'supplier_payments', 'supplier_payment_allocations']) {
    const live = await db.all<{ row_id: number }>(
      `SELECT t.id AS row_id FROM "${tbl}" t
        JOIN sync_uid u ON u.tbl = ? AND u.local_id = t.id
        ${tbl === 'supplier_payments' || tbl === 'supplier_payment_allocations' ? '' : 'WHERE t.deleted_at IS NULL'} ORDER BY t.id LIMIT 200`, tbl).catch(() => []);
    for (const r of live) {
      const key = `${tbl}:${r.row_id}`;
      if (!byKey.has(key)) byKey.set(key, { tbl, row_id: r.row_id, max_seq: 0 });
    }
  }
  const order = ['suppliers', 'supplier_purchases', 'supplier_returns', 'supplier_payments', 'supplier_payment_allocations'];
  const rows = [...byKey.values()].sort((a, b) =>
    order.indexOf(a.tbl) - order.indexOf(b.tbl) || a.max_seq - b.max_seq || a.row_id - b.row_id).slice(0, 200);
  if (!rows.length) return 0;
  const sig = sha256Hex(`${mine}|${peer}|${rows.map((r) => `${r.tbl}:${r.row_id}:${r.max_seq}`).join(',')}`);
  const lastAt = Date.parse(await setting(db, 'sync_digest_recovery_at') ?? '');
  if ((await setting(db, 'sync_digest_recovery_signature')) === sig
      && Number.isFinite(lastAt) && nowMs - lastAt < 600_000) return 0;
  const ordered = rows;
  await txFor(db).run(async () => {
    for (const r of ordered) {
      const exists = await db.get<{ x: number }>(`SELECT 1 AS x FROM "${r.tbl}" WHERE id = ?`, r.row_id).catch(() => undefined);
      // The entry this replaces is settled by the new one: a delivered-but-unacknowledged entry must not keep the
      // queue open beside its own replacement, or `pending` never returns to zero.
      await db.run("UPDATE change_log SET superseded_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tbl = ? AND row_id = ? AND sent_at IS NOT NULL AND acked_at IS NULL AND superseded_at IS NULL",
        r.tbl, r.row_id);
      await db.run('INSERT INTO change_log (tbl, row_id, op, actor) VALUES (?, ?, ?, ?)',
        r.tbl, r.row_id, exists ? 'update' : 'delete', 'sync-recovery');
    }
  });
  await putSetting(db, 'sync_digest_recovery_signature', sig);
  await putSetting(db, 'sync_digest_recovery_at', new Date(nowMs).toISOString());
  return ordered.length;
}

/**
 * The phone's side: download and apply the snapshot chunk by chunk, then verify record by record. Safe to call
 * repeatedly and to interrupt at any point: applied chunks are recorded in the same transaction as their rows, so
 * a resume never duplicates. The lock lifts only on verified digests, references and derived sums.
 */
/**
 * Delivered, never confirmed: the queue's one remaining dead end.
 *
 * A journal entry is marked sent the moment Firestore accepts its document, and nothing ever marks it unsent again. The
 * other device confirms with a watermark that cannot pass a document it did not apply, and it never re-reads behind its
 * own cursor. So one document the other device could not apply — a reference it could not resolve, a rule it could not
 * satisfy, a batch that threw — leaves this entry `sent` and `acked_at` NULL for ever: never applied, never re-sent,
 * never counted down. `pending` then never returns to zero, and every repair path that waits on an empty queue stays off.
 *
 * This is the repair: after a grace period, an entry in that state is re-journalled once under a NEW sequence (a new
 * document name, so a cursor that already passed the old one reads it) and the old entry is superseded. Re-applying a
 * row is idempotent by its uid, so a duplicate delivery lands once. Bounded to three attempts per row, at least five
 * minutes apart, so a row the other device genuinely refuses cannot turn into a publish loop.
 */
export const TRAPPED_GRACE_MS = 180_000;
export { TRAPPED_MAX_TRIES, TRAPPED_TRIES_PREFIX, exhaustedRowKeys } from '../database/changeLog';
export const TRAPPED_SPACING_MS = 300_000;
/** Once its quick attempts are used up a row is retried on this cadence, not dropped: an unacknowledged row keeps the
 *  reconcile gate shut, and the reconcile is the only thing that can name it and send it again. */
export const TRAPPED_SLOW_MS = 30 * 60_000;

export async function resendTrapped(db: ADb, nowMs: number = Date.now()): Promise<number> {
  // Delivered-never-confirmed AND frozen-never-sent (sent_at NULL, doc_id
  // assigned, aged past grace): both re-journal bounded, never wedge.
  const trapped = await db.all<{ seq: number; tbl: string; row_id: number; sent_at: string }>(
    `SELECT seq, tbl, row_id, COALESCE(sent_at, frozen_at) AS sent_at FROM change_log
      WHERE acked_at IS NULL AND superseded_at IS NULL
        AND (sent_at IS NOT NULL OR (doc_id IS NOT NULL AND frozen_at IS NOT NULL))
      ORDER BY seq LIMIT 50`).catch(() => []);
  const rows = trapped.filter((r) => (MERGE_ORDER as readonly string[]).includes(r.tbl));
  if (!rows.length) return 0;
  let resent = 0;
  for (const r of rows) {
    const key = `${TRAPPED_TRIES_PREFIX}${r.tbl}:${r.row_id}`;
    const tries = Number(await setting(db, key) ?? 0) || 0;
    const sentAt = Date.parse(r.sent_at);
    if (!Number.isFinite(sentAt) || nowMs - sentAt < TRAPPED_GRACE_MS) continue;
    if (tries > 0) {
      // Three quick attempts, then the same retry on a long cadence. Never abandoned: giving up left the row sent,
      // unacked and counted for ever, which is what kept the reconcile gate shut on both machines.
      const lastKey = `sync_repair_at:${r.tbl}:${r.row_id}`;
      const lastAt = Date.parse(await setting(db, lastKey) ?? '');
      const gap = tries >= TRAPPED_MAX_TRIES ? TRAPPED_SLOW_MS : TRAPPED_SPACING_MS;
      if (Number.isFinite(lastAt) && nowMs - lastAt < gap) continue;
    }
    const exists = await db.get<{ x: number }>(`SELECT 1 AS x FROM ${quote(r.tbl)} WHERE id = ?`, r.row_id).catch(() => undefined);
    await txFor(db).run(async () => {
      await db.run("UPDATE change_log SET superseded_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')\n                    WHERE seq = ? AND acked_at IS NULL AND superseded_at IS NULL", r.seq);
      await db.run('INSERT INTO change_log (tbl, row_id, op, actor) VALUES (?, ?, ?, ?)',
        r.tbl, r.row_id, exists ? 'update' : 'delete', 'sync-repair');
    });
    await putSetting(db, key, String(tries + 1));
    await putSetting(db, `sync_repair_at:${r.tbl}:${r.row_id}`, new Date(nowMs).toISOString());
    resent += 1;
  }
  return resent;
}

/**
 * The phone's side (owner direction): the first transfer applies as ONE complete batch,
 * never section by section. Every chunk is downloaded into local staging first (progress
 * still reports sections arriving, bars matching on both devices), the complete manifest
 * is verified, and only then is the whole snapshot applied in a single transaction with
 * record-level digest/reference verification inside it. Interruption before or during
 * apply leaves the previous live state untouched; download resumes automatically.
 * Snapshot-derived partial/wrong/unordered live data is corrected by that same batch
 * against the PC reference without asking; only genuinely divergent owner data that did
 * not come from a PC snapshot needs the one replace confirmation.
 */
export async function downloadBootstrap(
  db: ADb, phoneClient: FirestoreClient, phoneUid: string,
  opts: { maxChunks?: number; replaceConfirmed?: boolean } = {},
): Promise<BootstrapProgress> {
  const local = await localBootstrap(db);
  const generation = local.generation;
  // «انتظار تغييرات الهاتف» is gone. It existed because adopting used to wipe the phone first, so the phone's own unsent
  // work had to be flushed before it could be destroyed. Nothing is wiped any more and only a seed-only device may adopt,
  // so the phone's own rows simply survive the batch and travel to the other device afterwards as ordinary journal entries.
  // The state could not be reached without a wipe; the wipe is gone, so the state is gone rather than better explained.
  const manifest = generation ? await readManifest(phoneClient, generation) : null;
  // A stale/other generation's manifest must never apply: identity must match exactly.
  if (manifest && (manifest.generation !== generation || !manifest.ready)) {
    await setLocal(db, { state: 'bootstrapping', detail: 'waiting-manifest' });
    return { state: 'bootstrapping', detail: 'waiting-manifest', chunksDone: 0, chunksTotal: 0 };
  }
  if (!manifest) {
    return { state: 'bootstrapping', detail: 'waiting-manifest', chunksDone: 0, chunksTotal: 0 };
  }
  await putSetting(db, 'sync_bootstrap_chunks_total', String(manifest.chunks.length));
  const applied = new Set((await db.all<{ chunk_id: string }>(
    'SELECT chunk_id FROM sync_bootstrap_chunk WHERE generation = ?', generation)).map((r) => r.chunk_id));

  if (applied.size === 0) {
    // NEVER WIPE. This phone keeps whatever it holds until an adoption has actually succeeded end to end, and a phone
    // that has data of its own is never adopted over — not on the first chunk, not on a restart, not because a caller
    // passed `replaceConfirmed`. That flag used to be the door: it deleted every synced table before the first chunk, so
    // an interrupted adoption left him with nothing instead of with his own shop. The flag no longer opens anything; the
    // only thing that may adopt is a phone that is seed-only, and even that one is filled in place.
    if (!(await isSeedOnly(db))) {
      await setLocal(db, { state: 'verify-failed', detail: 'phone-has-data' });
      return { state: 'verify-failed', detail: 'phone-has-data', chunksDone: 0, chunksTotal: manifest.chunks.length };
    }
  }

  let doneThisRun = 0;
  for (const chunk of manifest.chunks) {
    if (applied.has(chunk.id)) continue;
    if (opts.maxChunks !== undefined && doneThisRun >= opts.maxChunks) {
      await setLocal(db, { state: 'bootstrapping', detail: null });
      return { state: 'bootstrapping', detail: 'interrupted', chunksDone: applied.size, chunksTotal: manifest.chunks.length };
    }
    const doc = await phoneClient.getDoc(`bootstrap/${generation}/chunks/${chunk.id}`);
    if (!doc) {
      await setLocal(db, { state: 'bootstrapping', detail: 'waiting-chunk' });
      return { state: 'bootstrapping', detail: 'waiting-chunk', chunksDone: applied.size, chunksTotal: manifest.chunks.length };
    }
    const body = String(doc.fields.body ?? '');
    if (sha256Hex(body) !== chunk.digest) {
      await setLocal(db, { state: 'verify-failed', detail: `chunk-digest:${chunk.id}` });
      await requestBootstrapRetry(db, phoneClient, generation, phoneUid).catch(() => false);
      return { state: 'verify-failed', detail: `chunk-digest:${chunk.id}`, chunksDone: applied.size, chunksTotal: manifest.chunks.length };
    }
    const entries = JSON.parse(await decodeChunkBody(body, String(doc.fields.encoding ?? chunk.encoding ?? ''))) as Array<{ tbl: MergeTable; row: Row }>;
    const rows: Partial<Record<MergeTable, Row[]>> = {};
    for (const entry of entries) {
      (rows[entry.tbl] ??= []).push({
        ...entry.row, __author: 'pc', __seq: manifest.cutoffSeq, __acceptedAt: manifest.createdAt,
      });
    }
    // STAGED, NOT APPLIED. The rows go into sync_adopt_stage (065) and the chunk is recorded in the same transaction, so an
    // adoption that stops here has changed nothing the shop can see: the live tables are still exactly as they were. The
    // whole batch is applied in one transaction once every chunk is in (below), which is the phone's shape too.
    await txFor(db).run(async () => {
      for (const entry of entries) {
        const uid = String((entry.row as Row & { uid?: unknown }).uid ?? `${entry.tbl}:${String(entry.row.id ?? '')}`);
        await db.run('INSERT OR IGNORE INTO sync_adopt_stage (generation, tbl, uid, row) VALUES (?, ?, ?, ?)',
          generation, entry.tbl, uid, JSON.stringify(entry.row));
      }
      await db.run('INSERT OR IGNORE INTO sync_bootstrap_chunk (generation, chunk_id) VALUES (?, ?)', generation, chunk.id);
    });
    applied.add(chunk.id);
    doneThisRun += 1;
    await writeBootstrapProgress(phoneClient, generation, phoneUid, applied.size,
      manifest.chunks.length, sectionsForChunks(manifest, applied), 'bootstrapping');
  }

  // Every chunk is in: apply the whole batch in ONE transaction, in merge order so parents land before children. Either
  // the shop adopts the snapshot completely or it adopts nothing; there is no half-applied state to recover from.
  await txFor(db).run(async () => {
    for (const tbl of MERGE_ORDER) {
      const staged = await db.all<{ row: string }>(
        'SELECT row FROM sync_adopt_stage WHERE generation = ? AND tbl = ? ORDER BY uid', generation, tbl);
      if (!staged.length) continue;
      const rows: Row[] = staged.map((r) => ({
        ...(JSON.parse(r.row) as Row), __author: 'pc', __seq: manifest.cutoffSeq, __acceptedAt: manifest.createdAt,
      }));
      await applyMergeBundle(db, { from: 'pc', rows: { [tbl]: rows } as Partial<Record<MergeTable, Row[]>> });
    }
    await db.run('DELETE FROM sync_adopt_stage WHERE generation = ?', generation);
  });

  await setLocal(db, { state: 'verifying', detail: null });
  await putSetting(db, 'sync_bootstrap_retry_asks', '0').catch(() => undefined);
  const mine = await digestDatabase(db);
  for (const tbl of MERGE_ORDER) {
    const want = manifest.tables[tbl];
    const got = mine[tbl]!;
    if (!want || want.count !== got.count || want.digest !== got.digest || want.derivedDigest !== got.derivedDigest) {
      const detail = `digest:${tbl}`;
      // CONDITION: a section that does not match is RE-FETCHED, by name. The whole transfer is not restarted and nothing
      // is cleared: only the chunk records that carry this table are dropped, so the next pass downloads exactly those
      // chunks again and re-applies their rows through the same merge (which is idempotent, so re-applying is safe).
      // A snapshot that keeps disagreeing after two attempts still surfaces as verify-failed, with the section named.
      const refetched = await refetchSection(db, generation, manifest, tbl);
      if (process.env.FM_RETRY_DEBUG) console.log('SECTION-MISMATCH', tbl, 'refetched=', refetched);
      if (refetched) {
        return { state: 'bootstrapping', detail: `refetch:${tbl}`, chunksDone: applied.size, chunksTotal: manifest.chunks.length };
      }
      await setLocal(db, { state: 'verify-failed', detail });
      // The phone asks for a fresh snapshot: the computer has the handler and the rule allows the write; the ask was
      // the missing line. Once per generation, and twice per transfer at most, so a section that will never reproduce
      // cannot walk the generation forward all night.
      await requestBootstrapRetry(db, phoneClient, generation, phoneUid).catch(() => false);
      return { state: 'verify-failed', detail, chunksDone: applied.size, chunksTotal: manifest.chunks.length };
    }
  }
  const refs = await referenceFailures(db);
  const waiting = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_waiting WHERE closed_at IS NULL'))?.n ?? 0;
  const deferred = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_deferred'))?.n ?? 0;
  const rejected = (await db.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM sync_conflict WHERE resolved_at IS NULL AND reason = 'rejected'"))?.n ?? 0;
  if (refs.length || waiting || deferred || rejected) {
    const detail = refs.length ? `references:${refs[0]}` : `held:waiting=${waiting},deferred=${deferred},rejected=${rejected}`;
    const restarted = await autoRestartSnapshot(db, generation, detail);
    if (restarted) return { state: 'bootstrapping', detail: 'auto-restart', chunksDone: 0, chunksTotal: manifest.chunks.length };
    await setLocal(db, { state: 'verify-failed', detail });
    return { state: 'verify-failed', detail, chunksDone: applied.size, chunksTotal: manifest.chunks.length };
  }

  // Verified. The ack is what lets the rules accept this phone's writes; the cursor starts at the cutoff, so
  // exactly the post-cutoff changes arrive next, each once in effect.
  const digest = sha256Hex(MERGE_ORDER.map((t) => `${t}:${mine[t]!.count}:${mine[t]!.digest}`).join('\n'));
  await phoneClient.patchDoc(`bootstrap/${generation}/meta/ack`, {
    generation, phoneUid, phoneInstance: await ensureInstance(db), digest, at: nowIso(),
  });
  await txFor(db).run(async () => {
    await db.run(`INSERT INTO sync_cursor (peer, instance, seq, at) VALUES ('pc', ?, ?, ?)
                  ON CONFLICT(peer, instance) DO UPDATE SET seq = excluded.seq, at = excluded.at`,
      manifest.pcInstance, manifest.cutoffSeq, nowIso());
    await db.run("UPDATE change_log SET superseded_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE sent_at IS NULL AND superseded_at IS NULL");
    await setLocal(db, {
      state: 'verified', peer_instance: manifest.pcInstance, cutoff_seq: manifest.cutoffSeq,
      manifest_digest: sha256Hex(JSON.stringify(manifest.tables)), detail: null,
    });
  });
  await recordHeartbeat(db, phoneClient, 'android').catch(() => false);
  return { state: 'verified', detail: null, chunksDone: applied.size, chunksTotal: manifest.chunks.length };
}

function sectionsForChunks(
  manifest: BootstrapManifest, applied: Set<string>,
): BootstrapSectionProgress[] {
  let currentSeen = false;
  return BOOTSTRAP_SECTIONS.map((sec) => {
    const arrived = manifest.chunks.every((c) => applied.has(c.id) || !(c.sections ?? []).includes(sec.key));
    const isDone = arrived && !currentSeen;
    const state: BootstrapSectionState = isDone ? 'done' : currentSeen ? 'pending' : 'current';
    if (!isDone) currentSeen = true;
    return { key: sec.key, label: sec.label, state };
  });
}
export async function writeBootstrapProgress(
  client: FirestoreClient, generation: number, phoneUid: string,
  chunksDone: number, chunksTotal: number, sections: BootstrapSectionProgress[], state: string,
): Promise<void> {
  await client.patchDoc(`bootstrap/${generation}/meta/progress`, {
    generation, phoneUid, chunksDone, chunksTotal,
    sections: JSON.stringify(sections), state, at: nowIso(),
  }).catch(() => undefined);
}

export interface PhoneBootstrapProgress {
  chunksDone: number; chunksTotal: number; sections: BootstrapSectionProgress[]; state: string;
}
export async function readBootstrapProgress(
  client: FirestoreClient, generation: number,
): Promise<PhoneBootstrapProgress | null> {
  const doc = await client.getDoc(`bootstrap/${generation}/meta/progress`).catch(() => null);
  if (!doc || Number(doc.fields.generation ?? 0) !== generation) return null;
  let sections: BootstrapSectionProgress[] = [];
  try { sections = JSON.parse(String(doc.fields.sections ?? '[]')) as BootstrapSectionProgress[]; } catch { sections = []; }
  return {
    chunksDone: Number(doc.fields.chunksDone ?? 0),
    chunksTotal: Number(doc.fields.chunksTotal ?? 0),
    sections: Array.isArray(sections) ? sections : [],
    state: String(doc.fields.state ?? ''),
  };
}

/** Mirror the phone-confirmed progress into local status storage: both bars, same numbers. */
export async function refreshPhoneProgress(db: ADb, pcClient: FirestoreClient, generation: number): Promise<void> {
  const progress = await readBootstrapProgress(pcClient, generation);
  if (!progress) return;
  const prev = await setting(db, CHUNKS_DONE_KEY);
  await putSetting(db, CHUNKS_DONE_KEY, String(progress.chunksDone));
  if (progress.chunksTotal > 0) await putSetting(db, 'sync_bootstrap_chunks_total', String(progress.chunksTotal));
  await putSetting(db, SECTIONS_KEY, JSON.stringify(progress.sections));
  if (prev !== String(progress.chunksDone)) {
    await putSetting(db, 'sync_bootstrap_progress_at', nowIso());
  }
}

const BOOTSTRAP_SWEEP_META = ['progress', 'ack', 'retry-request'] as const;

type BootstrapSweepPlan = {
  names: string[];
  settingWrites: Array<{ key: string; value: string }>;
  complete: boolean;
};

/**
 * Plan the same verified bootstrap-generation deletes as cleanupBootstrapGeneration,
 * but keep a resumable local cursor so one batch never exceeds the shared prune budget.
 */
async function planBootstrapSweep(
  db: ADb, pcClient: FirestoreClient, through: number, maxNames: number,
  remainingMs: () => number,
): Promise<BootstrapSweepPlan> {
  const names: string[] = [];
  const settingWrites: Array<{ key: string; value: string }> = [];
  const doneKey = (generation: number): string => `sync_bootstrap_sweep_done:${generation}`;
  const cursorKey = (generation: number): string => `sync_bootstrap_sweep_cursor:${generation}`;
  let generations: FsDoc[] = [];
  // The original sweep fell back to the verified current generation if collection listing was unavailable.
  // Keep that delete target behavior; never guess old generation ids.
  try { generations = await pcClient.listDocs('bootstrap', remainingMs()); }
  catch { generations = []; }
  const ids = new Set<number>();
  for (const doc of generations) {
    const generation = Number(doc.id);
    if (Number.isFinite(generation) && generation > 0 && generation <= through) ids.add(generation);
  }
  ids.add(through); // clean the verified generation even if its manifest/root doc is already absent

  for (const generation of [...ids].sort((a, b) => a - b)) {
    if (remainingMs() <= 0) return { names, settingWrites, complete: false };
    if (await setting(db, doneKey(generation)).catch(() => null) === '1') continue;
    let manifest: BootstrapManifest | null = null;
    try { manifest = await readManifest(pcClient, generation, remainingMs()); }
    catch {
      if (remainingMs() <= 0) return { names, settingWrites, complete: false };
      // Match the old cleanup behavior: a missing/unreadable manifest still
      // gets its fixed meta documents and root removed, but no guessed chunks.
    }
    const chunks = manifest?.chunks ?? [];
    const rawCursor = Number(await setting(db, cursorKey(generation)).catch(() => 0)) || 0;
    const start = Math.max(0, Math.min(chunks.length, rawCursor));
    const available = maxNames - names.length;
    if (available <= 0) return { names, settingWrites, complete: false };
    const take = Math.min(chunks.length - start, available);
    for (const chunk of chunks.slice(start, start + take)) names.push(`bootstrap/${generation}/chunks/${chunk.id}`);
    const nextCursor = start + take;
    if (nextCursor < chunks.length) {
      if (take > 0) settingWrites.push({ key: cursorKey(generation), value: String(nextCursor) });
      return { names, settingWrites, complete: false };
    }
    const fixed = [...BOOTSTRAP_SWEEP_META.map((meta) => `bootstrap/${generation}/meta/${meta}`), `bootstrap/${generation}`];
    if (names.length + fixed.length > maxNames) {
      if (take > 0) settingWrites.push({ key: cursorKey(generation), value: String(nextCursor) });
      return { names, settingWrites, complete: false };
    }
    names.push(...fixed);
    settingWrites.push({ key: cursorKey(generation), value: String(nextCursor) });
    settingWrites.push({ key: doneKey(generation), value: '1' });
  }
  return { names, settingWrites, complete: true };
}

/**
 * The computer sees the phone's ack: mark the phone verified in the control record and prune the snapshot chunks
 * The phone may already write — the rules accept its ack — so this is
 * bookkeeping and economy, not a gate the phone waits on.
 */
export async function checkBootstrapAck(db: ADb, pcClient: FirestoreClient, known?: ControlState | null, writeBack = true): Promise<boolean> {
  // The caller may already hold the control record. On 1 Jan the control READ was the call being refused with 429, and
  // re-reading it here threw away the one door out of bootstrapping: the ack was on the server the whole time. A caller
  // that already knows the generation and the phone takes the door with what it knows.
  let control: ControlState | null = known ?? null;
  if (!control) { try { control = await readControl(pcClient); } catch { return false; } }
  if (!control || control.phoneState !== 'bootstrapping') return false;
  const ack = await pcClient.getDoc(`bootstrap/${control.generation}/meta/ack`).catch(() => null);
  if (!ack || Number(ack.fields.generation ?? 0) !== control.generation
    || String(ack.fields.phoneUid ?? '') !== control.phoneUid) return false;
  // Only write the control record back when this is the record that was READ. A control rebuilt from local state is
  // enough to open the local door, but writing it would put invented values on the server: empty pairing and recovery
  // hashes, and whatever phone uid this device happens to hold. That is an authorisation change nobody asked for.
  if (writeBack) await writeControl(pcClient, { ...control, phoneState: 'verified' });
  await setLocal(db, { state: 'verified', detail: null });
  // Snapshot cleanup is queued by the PC's bounded post-exchange prune pass;
  // never hold this exchange promise open for housekeeping deletes.
  await db.run('DELETE FROM sync_bootstrap_stage WHERE generation = ?', control.generation);
  return true;
}

/**
 * Acknowledgements: after applying the peer's documents, a device says how far it got and which rows landed.
 * The sender advances each row's agreed baseline from what actually travelled — so the next edit's base is the
 * state both devices hold, and a price correction is judged against the agreed price, not a stale one.
 */
export interface AckRow { tbl: string; uid: string; seq: number }

export async function writeAck(
  client: FirestoreClient, role: DeviceRole, generation: number, peerInstance: string,
  throughSeq: number, rows: AckRow[], held: Array<{ tbl: string; uid: string }> = [],
): Promise<void> {
  await client.patchDoc(`acks/${role}`, {
    device: role, generation, peerInstance, throughSeq,
    rows: JSON.stringify(rows.slice(-1000)),
    // Rows received and deliberately parked waiting for a parent that has not arrived. The sender keeps them (they are
    // not lost) and stops counting them as work: re-sending cannot make them apply.
    held: JSON.stringify(held.slice(-1000)), at: nowIso(),
  });
}

export async function readAck(client: FirestoreClient, peer: DeviceRole, timeoutMs = 30_000): Promise<{ throughSeq: number; rows: AckRow[]; generation: number; held: Array<{ tbl: string; uid: string }> } | null> {
  const doc = await client.getDoc(`acks/${peer}`, timeoutMs).catch(() => null);
  if (!doc) return null;
  let rows: AckRow[] = [];
  try { rows = JSON.parse(String(doc.fields.rows ?? '[]')) as AckRow[]; } catch { rows = []; }
  let held: Array<{ tbl: string; uid: string }> = [];
  try {
    const parsed = JSON.parse(String(doc.fields.held ?? '[]')) as Array<{ tbl?: unknown; uid?: unknown }>;
    held = parsed.filter((h) => typeof h?.tbl === 'string' && typeof h?.uid === 'string').map((h) => ({ tbl: String(h.tbl), uid: String(h.uid) }));
  } catch { held = []; }
  return { throughSeq: Number(doc.fields.throughSeq ?? 0), rows, generation: Number(doc.fields.generation ?? 0), held };
}

/** Advance agreed baselines for rows the peer confirmed. Idempotent; safe to run on every exchange. */
export async function advanceBaselinesFromAck(db: ADb, client: FirestoreClient, role: DeviceRole): Promise<number> {
  const peer: DeviceRole = role === 'pc' ? 'android' : 'pc';
  if (role === 'pc') {
    // Entries at/before the snapshot cutoff travelled inside the snapshot;
    // they are not pending steady-state work awaiting an ack.
    await db.run(`UPDATE change_log SET acked_at = COALESCE(acked_at, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
                  WHERE superseded_at IS NULL AND seq <= COALESCE((SELECT cutoff_seq FROM sync_bootstrap WHERE id = 1), 0)`).catch(() => undefined);
  }
  const unacked = (await db.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM change_log WHERE acked_at IS NULL AND superseded_at IS NULL AND sent_at IS NOT NULL").catch(() => null))?.n ?? 1;
  const seenEarly = Number(await setting(db, `sync_ack_seen:${peer}`) ?? 0) || 0;
  if (unacked === 0 && seenEarly > 0) return 0;
  const ack = await readAck(client, peer);
  if (!ack) return 0;
  // The peer says, every time it acknowledges, which of this device's rows it is holding. Written here so the gate and
  // the send queue read one answer, from one place.
  await putSetting(db, PEER_HELD_KEY, JSON.stringify((ack.held ?? []).map((h) => `${h.tbl}:${h.uid}`))).catch(() => undefined);
  const seenKey = `sync_ack_seen:${peer}`;
  const seen = Number(await setting(db, seenKey) ?? 0) || 0;
  let advanced = 0;
  await txFor(db).run(async () => {
    for (const row of ack.rows) {
      if (row.seq <= seen) {
        await db.run("UPDATE change_log SET acked_at = COALESCE(acked_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE seq = ? AND tbl = ?", row.seq, row.tbl);
        continue;
      }
      const entry = await db.get<{ row_json: string | null; tbl: string; row_id: number }>(
        'SELECT row_json, tbl, row_id FROM change_log WHERE seq = ?', row.seq);
      if (!entry?.row_json || entry.tbl !== row.tbl) continue;
      const published = JSON.parse(entry.row_json) as Row;
      const current = await db.get<Row>(`SELECT * FROM ${quote(row.tbl)} WHERE id = ?`, entry.row_id);
      if (!current) continue;
      // If nothing newer was typed here, the agreed state is the row as it stands; otherwise it is exactly what
      // travelled, and the newer edit will publish against that base.
      const agreed = snapshotOf(current, row.tbl) === snapshotOf({ ...published, id: entry.row_id }, row.tbl)
        ? current : { ...published, id: entry.row_id };
      await db.run(
        `INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?)
         ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot, synced_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
        row.tbl, entry.row_id, snapshotOf(agreed, row.tbl));
      await db.run("UPDATE change_log SET acked_at = COALESCE(acked_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE seq = ?", row.seq);
      advanced += 1;
    }
    if (ack.throughSeq > 0) await db.run(
      "UPDATE change_log SET acked_at = COALESCE(acked_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE seq <= ? AND superseded_at IS NULL",
      ack.throughSeq);
    if (ack.throughSeq > seen) await putSetting(db, seenKey, String(ack.throughSeq));
  });
  // The peer's watermark moved: rows that used up their quick attempts get a fresh set, the same way a moving peer
  // resets the reconcile throttle. Without this a row abandoned once stays abandoned across a perfectly healthy peer.
  if (ack.throughSeq > seen) await db.run("DELETE FROM settings WHERE key LIKE 'sync_repair_tries:%'").catch(() => undefined);
  await clearSettledRepairTries(db);
  return advanced;
}

/**
 * A row the peer confirmed has nothing left to repair.
 *
 * resendTrapped counts its attempts per row so a row the other device genuinely refuses cannot become a publish loop.
 * Those counters are only about work still outstanding: once every entry for a row is acknowledged there is no
 * outstanding work, and a later trapped change to the same row must start its own count — otherwise the row is capped
 * for ever at three attempts it used up days ago, and the next change to it is never re-sent at all.
 */
export async function clearSettledRepairTries(db: ADb): Promise<number> {
  const open = `SELECT 'sync_repair_tries:' || tbl || ':' || row_id FROM change_log
                 WHERE acked_at IS NULL AND superseded_at IS NULL
                UNION ALL
                SELECT 'sync_repair_at:' || tbl || ':' || row_id FROM change_log
                 WHERE acked_at IS NULL AND superseded_at IS NULL`;
  const r = await db.run(`DELETE FROM settings
     WHERE (key LIKE 'sync_repair_tries:%' OR key LIKE 'sync_repair_at:%')
       AND key NOT IN (${open})`).catch(() => ({ changes: 0 } as { changes: number }));
  return r.changes;
}

export const PRUNE_MAX_NAMES = 200;
export const PRUNE_MAX_ELAPSED_MS = 1200;

/**
 * Server kept clean: only acknowledged journal documents and the same verified bootstrap-generation docs are removed.
 * The PC makes one atomic delete commit per pass, shared across both sets, with a total name and elapsed-time budget.
 */
export async function pruneQueue(db: ADb, pcClient: FirestoreClient, control: ControlState): Promise<number> {
  if (control.phoneState !== 'verified') return 0;
  const startedAt = Date.now();
  const remainingMs = (): number => Math.max(0, PRUNE_MAX_ELAPSED_MS - (Date.now() - startedAt));
  const lastPrune = Date.parse(await setting(db, 'sync_prune_last_at') ?? '');
  if (Number.isFinite(lastPrune) && Date.now() - lastPrune < 300_000) return 0;
  await putSetting(db, 'sync_prune_last_at', nowIso()).catch(() => undefined);

  const selected: string[] = [];
  const journalProgress: Array<{ key: string; upto: number; limit: number; count: number }> = [];
  const collectJournal = async (device: DeviceRole, instance: string, upto: number): Promise<void> => {
    const limit = PRUNE_MAX_NAMES - selected.length;
    if (upto <= 0 || !instance || limit <= 0 || remainingMs() <= 0) return;
    const key = `sync_pruned_through:${device}:${instance}`;
    const from = Number(await setting(db, key).catch(() => 0)) || 0;
    if (upto <= from || remainingMs() <= 0) return;
    let names: string[];
    try { names = await pcClient.changeNames(device, instance, from, upto, limit, remainingMs()); }
    catch { return; }
    const unique = [...new Set(names)].slice(0, limit);
    selected.push(...unique.map((name) => `changes/${name}`));
    journalProgress.push({ key, upto, limit, count: unique.length });
  };

  // These acknowledgements say what each peer has received and applied.
  const myAck = remainingMs() > 0 ? await readAck(pcClient, 'pc', remainingMs()) : null;
  const phoneAck = remainingMs() > 0 ? await readAck(pcClient, 'android', remainingMs()) : null;
  await collectJournal('pc', control.pcInstance, phoneAck?.throughSeq ?? 0);
  await collectJournal('android', control.phoneInstance, myAck?.throughSeq ?? 0);

  let bootstrapPlan: BootstrapSweepPlan | null = null;
  const sweepKey = `sync_bootstrap_swept:${control.generation}`;
  const sweptAt = await setting(db, sweepKey).catch(() => null);
  if (!sweptAt && selected.length < PRUNE_MAX_NAMES && remainingMs() > 0) {
    bootstrapPlan = await planBootstrapSweep(db, pcClient, control.generation, PRUNE_MAX_NAMES - selected.length, remainingMs)
      .catch(() => ({ names: [], settingWrites: [], complete: false }));
    selected.push(...bootstrapPlan.names);
  }

  const uniqueDeletes = [...new Set(selected)];
  let committed = true;
  if (uniqueDeletes.length && remainingMs() > 0) {
    try { await pcClient.deleteDocs(uniqueDeletes, remainingMs()); }
    catch { committed = false; }
  } else if (uniqueDeletes.length) {
    committed = false;
  }
  if (!committed) return 0;

  // Advance only a short page. An exactly-full page is intentionally retried from
  // its old cursor; the just-deleted names are absent, so the next pass continues safely.
  for (const p of journalProgress) {
    if (p.count < p.limit) await putSetting(db, p.key, String(p.upto)).catch(() => undefined);
  }
  if (bootstrapPlan) {
    for (const p of bootstrapPlan.settingWrites) await putSetting(db, p.key, p.value).catch(() => undefined);
    if (bootstrapPlan.complete) await putSetting(db, sweepKey, nowIso()).catch(() => undefined);
  }
  return uniqueDeletes.length;
}

/** The computer's journal rotated (restore): new generation, phone fenced until it pairs again. */
export async function writeControlEpoch(
  db: ADb, pcClient: FirestoreClient, control: ControlState, pcInstance: string,
): Promise<ControlState> {
  const next: ControlState = {
    ...control, generation: control.generation + 1, pcInstance,
    phoneUid: '', phoneInstance: '', phoneState: 'none', pairingCodeHash: '', pairingExpiresAt: '',
  };
  await writeControl(pcClient, next);
  await setLocal(db, { state: 'verified', generation: next.generation, peer_uid: null, peer_instance: null, detail: 'instance-rotated' });
  return next;
}
