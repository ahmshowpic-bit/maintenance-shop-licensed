/**
 * The exchange with the phone, from this program's side: what is waiting, what he still has to answer, and the run itself.
 * The engine is in core/sync; this is the part the window and the router talk to.
 *
 * The folder on Google Drive is injected (`drive`), so the real Electron/Drive implementation is used in the program and a
 * plain object in the proofs — the code path is the same one.
 */
import { AppError } from '../../core/errors';
import type { Db } from '../../core/database/connection';
import type { ADb } from '../../core/database/adb';
import { NodeADb } from '../../core/database/adb-node';
import { pendingCount, pendingRowsForDisplay, type PendingRowLine } from '../../core/database/changeLog';
import { loadFirestoreConfig, type FirestoreConfig } from '../../core/sync/firestoreConfig';
import { type FirestoreClient } from '../../core/sync/firestoreClient';
import { deviceIdentity, withDeviceClient } from '../../core/sync/deviceAuth';
import {
  bootstrapStatus, claimShop, confirmRecoverySaved, linkShop, linkedShopId, localBootstrap, readControl, recoverShop, startPairing,
  type BootstrapStatus,
} from '../../core/sync/protocol';
import { markReviewSeen, openReview, resolveReviewChoice, reviewCount, type ReviewEntry } from '../../core/sync/merge';
import { listenQueue, type QueueListener } from '../../core/sync/firestoreListen';
import { diagHeaderText, recordSyncDiag, syncDiagFacts } from '../../core/sync/diagnostics';
import { ensureInstance } from '../../core/sync/instance';
import { identityBranch, identitySentence, type IdentityBranch } from '../../core/sync/identityVerdict';
import { identityLogLine } from '../../core/sync/refusal';
import { sessionActionNeeded, syncTruth, visibleSessionProblem } from '../../core/sync/sessionState';
import type { SyncTruth } from '../../core/sync/sessionState';
import { createInstantSync, registerInstantSync } from '../../core/sync/instantSync';
import { createPeerFeedRestartGuard, createSyncSupervisor, shouldTouchFirebase, SUPERVISOR_INTERVAL_MS, supervisorBackoffMs, listenerRecovery, feedMayStart, type SyncSupervisor } from '../../core/sync/supervisor';
import { refreshPeerPresence, storedFigureMismatches } from '../../core/sync/presence';
import type { FirebaseApp } from 'firebase/app';
import { failureDetail, failureKind, failureText } from '../../core/sync/failureText';
import { clearQuotaQuiet, isQuotaRefusal, noteQuotaRefusal, quotaQuiet, quotaQuietUntil } from '../../core/sync/quotaGuard';
import { owingCustomers, tableCounts, type ComparePayload } from '../../core/sync/compare';
import { pruneQueue } from '../../core/sync/prune';
import { firestoreExchange, PASS_BUDGET_MS, quotaSupervisorState } from '../../core/sync/firestore';
import { pruneRecent, recentChanges, type RecentChange } from '../../core/sync/recent';
import { createCompareSession, publishCompareResponse, readCompareSession, reJournalOwnedRows } from '../../core/sync/compareResend';
import { autoReconcile, recordPassGate, unresolvedFromStore, type ReconcileResult } from '../../core/sync/autoReconcile';
import type { CompareSessionView } from '../../core/sync/compareResend';
import { detectDuplicates, openDuplicates, type DuplicatePair } from '../../core/sync/duplicates';
import {
  differingFields, dismissSuspect, droppedCount, markReportsSeen, openConflictCount, openConflicts, openDropped, openNoticeCount, openNotices, openReportCount, openReports,
  openSuspects, resolveConflict, resolveNotice, restoreDropped, suspectCount, type ConflictField, type DroppedPayment, waitingCount } from '../../core/sync/conflicts';
import { displayDeviceCode } from '../../../../shared/deviceCode';

/** Google Drive is backup only. Sync is Firestore or nothing: there is no Drive packet fallback any more. */

export interface SyncSkipped { tbl: string; remoteId: number; why: string }
export interface SyncRunResult {
  sent: number; acknowledged: number; received: number; updated: number;
  questions: number; pending: number; conflicts: number; notices: number;
  skipped: SyncSkipped[];
  /** publish failures + contained step failures this run (Android parity) */
  failed: number;
  /** contained steps that failed while the exchange continued, with step names */
  containedErrors?: string[];
  publishFailed?: number;
  /** one line for the log: identity branch, control vs device generation and instance, and the conditions that fail */
  identity?: { branch: string; controlGeneration: number | null; controlInstance: string; deviceGeneration: number; deviceInstance: string; controlUid: string; deviceUid: string; phoneState: string; failing: string[] };
  /** every refused publish this run, with the rule conditions that refused it */
  refusals?: { tbl: string; rowId: number; conditions: string[] }[];
  /** where the run stopped: 'exchange' when it really exchanged, otherwise the gate that returned early */
  gate?: string;
  /** the exchange's own state and detail, so a quiet run cannot look like a healthy one */
  state?: string;
  detail?: string | null;
  closedWaiting?: number;
  openWaiting?: number;
  waitingCandidates?: number;
  waitingResolved?: number;
}
/** What the exchange at start actually did. Kept in memory: the program runs it once per opening, so this is that run. */
export interface SyncLastRun { at: string; sent: number; received: number; updated: number; questions: number; pending: number }
/** Why the last attempt did not happen or did not finish: `skipped` = it never started (no readable Google link). */
export interface SyncProblem {
  at: string; kind: 'skipped' | 'error';
  /** what the card shows: Arabic, and only ever his words */
  message: string;
  /** the raw library text, for a log line. Never rendered. */
  detail?: string;
}
export interface SyncStatus {
  pending: number; conflicts: number; notices: number; dropped: number;
  /** The unacknowledged rows themselves, named: what the other device has not confirmed, not just how many. */
  pendingRows?: PendingRowLine[];
  /** pairing/bootstrap state, progress, the code on screen and the one-time recovery code */
  bootstrap: BootstrapStatus;
  /** values that lost a same-field conflict or a delete-vs-edit, kept in the clear review log */
  review: number;
  /** rows held here because the row they point at has not arrived: they apply by themselves, nothing to answer */
  waiting?: number;
  /** the feed that makes sync instant: state, how many documents it delivered, and the reason it is dead. Null when off. */
  listener: { state: 'attaching' | 'live' | 'error'; delivered: number; lastAt: string | null; reason: string | null } | null;
  /** why there is no listener: no config, no signed-in session, or the SDK refused */
  listenerWhy: 'no-config' | 'no-session' | 'sdk' | null;
  listenerError: string | null;
  /** null until an exchange finishes in this session */
  last: SyncLastRun | null;
  /** rows the automatic pass still cannot place on the peer: the only reconciliation state a person may need */
  reconcileUnresolved: Array<{ tbl: string; count: number }>;
  /** null when the last attempt was fine; set when it was skipped or failed, so the card says it instead of staying silent */
  problem: SyncProblem | null;
  /** Set by the program when the engine's thread has not answered in time: the card says the sync is late instead of
   *  showing a stale truth as if it were current. Never set by the engine itself. */
  workerStalled?: boolean;
  /** Which host runs the engine: its own thread (normal), or this process because that thread could not start. Set by the
   *  program, never by the engine; the card mentions it only when it is the fallback. */
  engineMode?: 'worker' | 'child' | 'off';
  /** a live Google session exists on this computer; false = disconnected, sync stopped until he reconnects */
  signedIn: boolean;
  sessionActionNeeded: boolean;
  /** stored Google grant exists (Drive linked): a dead token restores itself, no re-link */
  grantLinked: boolean;
  /** the grant itself is dead: the one state that asks him to re-link */
  needsReauth: boolean; needsReauthAt: string | null; needsReauthEvidence: string | null; tokenRenewedAt: string | null;
  /** true only while an exchange attempt is genuinely in flight right now */
  attempting: boolean;
  /** when the last attempt finished, success or failure: what tells "just failed" from "nothing has tried for an hour" */
  lastAttemptAt: string | null;
  /** the one state the card shows, decided here from the facts above */
  truth: SyncTruth;
}
export interface SyncConflictDto {
  id: number; tbl: string; remoteId: number; localId: number; reason: 'changed-here' | 'missing-reference' | 'rejected'; at: string;
  /** for a refused row: the sentence he reads, and which device it came from */
  detail: string | null; peer: string | null;
  fields: ConflictField[];
  /** the row in his words: «جهاز في الإصلاح: MB-0001», «عميل: محمد» */
  label: string;
}
export interface SyncNoticeDto { id: number; tbl: string; remoteId: number; localId: number | null; at: string; label: string }
/** A payment the exchange did not count twice. Shown next to the questions; one action puts it back. */
export interface SyncDroppedDto {
  id: number; tbl: string; at: string; amount: number; label: string; note: string | null;
  /** folded = counted once (he can record it again) | suspect = both counted, it might be the same payment */
  kind: 'folded' | 'suspect';
  /** for a suspect note: the two times */
  aAt?: string; bAt?: string;
}

const sum = (m: Record<string, number> | undefined): number => Object.values(m ?? {}).reduce((s, n) => s + n, 0);

/** How the row is named in a question, using the value this device holds. */
const labelOf = (tbl: string, row: Record<string, unknown> | null): string => {
  if (!row) return '';
  const s = (k: string): string => (typeof row[k] === 'string' ? (row[k] as string) : '');
  if (tbl === 'repairs') return displayDeviceCode(s('device_code'), s('code_prefix') || null, Number(row.code_number) || null);
  if (tbl === 'customers' || tbl === 'suppliers' || tbl === 'items' || tbl === 'technicians') return s('name');
  if (tbl === 'device_models') return s('name');
  if (tbl === 'categories') return s('name');
  return '';
};

/** How often the exchange tick asks. Ten seconds: a change still reaches the other side while both are open, and a burst
 *  ceiling stops being fed by a five-second rhythm. */
export const SYNC_TICK_MS = 10_000;

export class SyncService {
  private running: Promise<SyncRunResult> | null = null;
  /** The queue pushed while the program is open, so a change from the phone lands in seconds. Null on the Drive path. */
  private watch: QueueListener | null = null;
  private watchLive = false;
  /** Why the feed is not running, in a word the card turns into his language. Null when it is. */
  private watchWhy: 'no-config' | 'no-session' | 'sdk' | null = null;
  private watchError: string | null = null;
  /** The shop-account client from the sign-in screen (the same Google consent). It names the shop and can claim or
   *  recover it; the data plane speaks as this installation's own device identity. Null until he links. */
  private session: FirestoreClient | null = null;
  /** the FIREBASE id token: REST bookkeeping only, never a Google credential */
  private sessionToken: string | null = null;
  /** the signed-in Firebase app: the listener reuses this identity as-is */
  private sessionApp: FirebaseApp | null = null;
  private claimed = false;
  /** True only after the owner himself pressed «فصل الحساب». A dead/expired session is NOT this:
   *  it is restored from the stored Google grant automatically, with no owner action. */
  private explicitDisconnect = false;
  private restoring: Promise<boolean> | null = null;
  private lastRestoreAt = 0;
  /** Bounded peer-heartbeat read for the closed exchange gate. */
  private lastPresenceAt = 0;
  private peerFeedHealth = createPeerFeedRestartGuard();
  private peerFeedRebuildRequested = false;

  setQueueSession(client: FirestoreClient | null, idToken: string | null = null, opts?: { explicitDisconnect?: boolean; app?: FirebaseApp | null }): void {
    this.session = client;
    this.sessionToken = idToken;
    this.sessionApp = client ? (opts?.app ?? this.sessionApp) : null;
    this.claimed = false;
    if (client) { this.explicitDisconnect = false; return; }
    void this.watch?.stop(); this.watch = null;
    if (opts?.explicitDisconnect) {
      this.explicitDisconnect = true;
      this.stopAutoRun();
      this.problem = { at: new Date().toISOString(), kind: 'skipped', message: 'الحساب مفصول، فالمزامنة متوقفة ولن تعمل تلقائيًا. أعد ربط حساب Google لاستئنافها.' };
    }
  }

  /** License tamper evidence: drop the live session keys and stop the exchange; nothing restores them
   *  until allowSessionRestore() after a license recovery. The stored Google grant itself is kept. */
  wipeSessionKeys(): void {
    this.setQueueSession(null, null, { explicitDisconnect: true });
  }
  /** License recovered: the stored grant may restore the session again (the caller re-runs the restore). */
  allowSessionRestore(): void {
    this.explicitDisconnect = false;
  }

  /** Firebase reported the session dead (expired/revoked grant). Not an owner disconnect:
   *  drop it and immediately try to restore from the stored Google grant. */
  sessionDied(): void {
    this.setQueueSession(null);
    void this.ensureSession(true).catch(() => undefined);
  }

  /**
   * One account session, restored by itself. Drive and sync share the same stored Google
   * grant; an expired access/Firebase token must never need a manual disconnect/re-link
   * cycle. Attempts are deduped and throttled; pairing forces one. Explicit disconnect
   * is the only state that blocks restore.
   */
  async ensureSession(force = false): Promise<boolean> {
    if (!this.allowed) return false;
    if (this.session) return true;
    if (this.explicitDisconnect || !this.o.restoreSession) return false;
    if (this.restoring) return this.restoring;
    if (Date.now() - this.lastRestoreAt < (force ? 10_000 : 30_000)) return false;
    this.lastRestoreAt = Date.now();
    this.restoring = (async () => {
      try {
        // Google/Drive restore is never allowed to hang sync: a missing
        // OAuth secret or a stuck token endpoint times out and the verified
        // device identity keeps exchanging on its own.
        return await Promise.race([
          this.o.restoreSession!(),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 8_000)),
        ]);
      } catch { return false; }
      finally { this.restoring = null; }
    })();
    const ok = await this.restoring;
    if (ok && this.session) this.startAutoRun(SYNC_TICK_MS);
    return ok && this.session !== null;
  }

  /** Link the shop and claim it for this computer identity (or recognise ourselves / report fenced). */
  private async ensureClaimed(cfg: FirestoreConfig): Promise<void> {
    if (this.claimed || !this.session) return;
    const db = this.adb();
    const shopId = this.session.shopId();
    await linkShop(db, shopId);
    const identity = await deviceIdentity(db, cfg);
    this.session.setShopId(shopId);
    await claimShop(db, this.session, identity.uid);
    this.claimed = true;
  }
  private last: SyncLastRun | null = null;
  private offlineStreak = 0;
  private duplicatesScanned = false;
  private lastPruneAt = 0;
  private problem: SyncProblem | null = null;
  constructor(private readonly o: {
    db: Db; device: string; peer: string;
    /** Records a payment exactly as one he types (the ledger and the journal follow it). Null when not wired. */
    addPayment?: (repairId: number, a: { amount: number; note: string | null; paidAt: string }) => Promise<number | null> | number | null;
    /** The Firebase config, when it was injected: the shop account comes with it for the test pair. Null keeps Drive. */
    firebase?: () => FirestoreConfig | null;
    /** The feed's factory, injected so a proof can watch it die and come back. Defaults to the real listener. */
    listen?: (a: Parameters<typeof listenQueue>[0]) => Promise<QueueListener>;
    /** The home screen's own figures, so «مقارنة الجهازين» cannot disagree with the card it sits under. */
    dashboard?: (month?: string) => Promise<{ treasury: { profit?: number; monthProfit: number; capital: number }; stock: { inventoryValue: number }; repairs: { outstanding: number }; suppliers: { outstanding: number } }>;
    /** Restore the sync session from the stored Google grant (same grant Drive uses). True when live. */
    restoreSession?: () => Promise<boolean>;
    /** Stored-grant truth from the Google link: distinguishes a refreshing token from a dead grant. */
    grantState?: () => { linked: boolean; needsReauth: boolean; needsReauthAt?: string | null; needsReauthEvidence?: string | null; tokenRenewedAt?: string | null };
    /** Successful exchange proof: clears any stale persisted reauth flag. */
    onExchangeSuccess?: () => void;
    /** License feature gate: false = the signed license does not include sync, so no exchange, listener,
     *  session restore or pairing may run. Absent = allowed (tests, legacy wiring). */
    syncAllowed?: () => boolean;
  }) {}

  private get allowed(): boolean { return this.o.syncAllowed?.() ?? true; }
  private assertAllowed(): void {
    if (!this.allowed) throw new AppError('FEATURE_LOCKED', 'ميزة المزامنة مع الهاتف غير مشمولة في ترخيصك الحالي. رقِّ اشتراكك لتفعيلها بالتواصل مع الدعم.', 403);
  }

  private adb(): NodeADb { return new NodeADb(this.o.db); }

  private cfgCache: FirestoreConfig | null = null;
  /** The injected/loaded config. A found config is cached: the 5s exchange and the status
   *  poll used to re-read and re-parse the file from disk on every tick. A missing config is
   *  re-checked each time, so a config dropped in later is picked up without a restart. */
  private config(): FirestoreConfig | null {
    if (this.o.firebase) return this.o.firebase();
    this.cfgCache ??= loadFirestoreConfig();
    return this.cfgCache;
  }

  /**
   * Why the feed is not running, worked out from the state itself and not only from a failed attempt: the card asks for it
   * before any exchange has tried to watch, and "not started yet" is not an answer he can act on.
   */
  private whyNoListener(): 'no-config' | 'no-session' | 'sdk' | null {
    if (this.watch?.running()) return null;
    const cfg = this.config();
    if (!cfg) return 'no-config';
    if (!this.session) return 'no-session';
    return this.watchWhy;
  }

  async status(): Promise<SyncStatus> {
    void this.ensureSession(true).catch(() => false); // background only: card/status never waits on Google restore
    const db = this.adb();
    const [bootstrap, review, pending, conflicts, notices, waiting, dropped, suspects] = await Promise.all([
      bootstrapStatus(db, 'pc'), reviewCount(db), pendingCount(db), openConflictCount(db),
      openNoticeCount(db), waitingCount(db), droppedCount(db), suspectCount(db),
    ]);
    // Proof beats a stale persisted flag: live session or a successful exchange/peer
    // activity in the last 30 minutes clears needsReauth instead of warning over working sync.
    if (this.session || (bootstrap.state === 'verified' && bootstrap.lastExchangeAt && Date.now() - Date.parse(bootstrap.lastExchangeAt) <= 30 * 60_000)) { try { this.o.onExchangeSuccess?.(); } catch { /* ignore */ } }
    return {
      bootstrap, review, pending, conflicts, notices, waiting,
      pendingRows: await pendingRowsForDisplay(db).catch(() => []),
      reconcileUnresolved: await unresolvedFromStore(this.adb()).catch(() => []),
      dropped: dropped + suspects,
      listener: this.watch?.health() ?? null,
      listenerWhy: this.whyNoListener(),
      listenerError: this.watchError,
      last: this.last,
      // A failure that a later exchange has already beaten must never sit on the card: he would read a stale warning
      // over a queue that is empty and a sync that is working.
      problem: (() => {
        const p = this.problem && (!this.last || this.problem.at >= this.last.at) ? this.problem : null;
        const grant = this.o.grantState?.() ?? { linked: false, needsReauth: false };
        const visible = visibleSessionProblem(p, {
          signedIn: this.session !== null, bootstrapState: bootstrap.state,
          peerOnline: bootstrap.peerOnline, reconciling: bootstrap.reconciling,
          grantLinked: grant.linked, needsReauth: grant.needsReauth, needsReauthAt: grant.needsReauthAt, needsReauthEvidence: grant.needsReauthEvidence, tokenRenewedAt: grant.tokenRenewedAt,
          explicitlyDisconnected: this.explicitDisconnect,
          lastExchangeAt: bootstrap.lastExchangeAt,
        });
        if (!visible && p) this.problem = null;
        return visible;
      })(),
      attempting: this.running !== null,
      lastAttemptAt: this.lastAttemptAt,
      truth: (() => {
        const shown = this.problem && (!this.last || this.problem.at >= this.last.at) ? this.problem : null;
        const grant = this.o.grantState?.() ?? { linked: false, needsReauth: false };
        return syncTruth({
          attempting: this.running !== null,
          lastSuccessAt: bootstrap.lastExchangeAt,
          lastAttemptAt: this.lastAttemptAt,
          lastFailure: shown ? { at: shown.at, message: shown.message } : null,
          signedIn: this.session !== null,
          grantLinked: grant.linked || ['verified','bootstrapping','verifying'].includes(bootstrap.state) || bootstrap.generation > 0,
          needsReauth: grant.needsReauth,
        });
      })(),
      signedIn: this.session !== null || ['verified','bootstrapping','verifying'].includes(bootstrap.state),
      grantLinked: (this.o.grantState?.() ?? { linked: false }).linked || ['verified','bootstrapping','verifying'].includes(bootstrap.state) || bootstrap.generation > 0,
      needsReauth: (this.o.grantState?.() ?? { needsReauth: false }).needsReauth,
      needsReauthAt: this.o.grantState?.().needsReauthAt ?? null, needsReauthEvidence: this.o.grantState?.().needsReauthEvidence ?? null, tokenRenewedAt: this.o.grantState?.().tokenRenewedAt ?? null,
      sessionActionNeeded: sessionActionNeeded({
        signedIn: this.session !== null, bootstrapState: bootstrap.state,
        peerOnline: bootstrap.peerOnline, reconciling: bootstrap.reconciling,
        grantLinked: (this.o.grantState?.() ?? { linked: false }).linked || ['verified','bootstrapping','verifying'].includes(bootstrap.state) || bootstrap.generation > 0,
        needsReauth: (this.o.grantState?.() ?? { needsReauth: false }).needsReauth, needsReauthAt: this.o.grantState?.().needsReauthAt, needsReauthEvidence: this.o.grantState?.().needsReauthEvidence, tokenRenewedAt: this.o.grantState?.().tokenRenewedAt,
        explicitlyDisconnected: this.explicitDisconnect,
        lastExchangeAt: bootstrap.lastExchangeAt,
      }),
    };
  }

  /** One exchange. Safe to call on every open: a second run in the same moment joins the first instead of stacking. */
  private autoRun: ReturnType<typeof setInterval> | null = null;
  /** the reconcile pass's own clock, never the exchange tick's */
  private reconcileTimer: ReturnType<typeof setInterval> | null = null;
  private autoTickInFlight = false;
  private autoFailures = 0;
  private autoNextAt = 0;
  /** the feed failed: when the next attach attempt is allowed, so a dead listener is rebuilt instead of staying dead */
  private listenerNextAt = 0;
  private listenerRebuilds = 0;

  /**
   * While the program is open the exchange repeats, so his edits leave without a restart and the other device's arrive
   * without one either. This is the same `run()` the launch does — the launch is only the first tick of it. `run()` returns
   * the in-flight promise, so a slow exchange delays the next tick instead of stacking on it, and nothing is published twice.
   *
   * The tick stays fixed on purpose: it is what already recovered on its own three minutes after a drop, so a failure is
   * retried by the next tick rather than by a new mechanism.
   */
  /** Instant publish/ack: local saves and listener applies nudge within ~200ms. */
  private instant = createInstantSync({ run: async () => { await this.run(); } });
  nudge(): void { this.instant.nudge(); }

  private supervisor: SyncSupervisor | null = null;
  /** when the last exchange attempt finished (success or failure): the card tells "just failed" from "not trying" */
  private lastAttemptAt: string | null = null;
  /** what the diagnostic line needs to name the gate the attempt reached (see core/sync/diagnostics) */
  private diag: { gate: string; bootstrap?: string; detail?: string | null; shopId?: boolean; listener?: string } = { gate: 'start' };
  /**
   * The one number the tick uses. It was written twice (5s here, 10s in the window's start) and the second call never
   * took effect once the first had armed, so the app's real rhythm was whichever call won the race — five seconds, the
   * rhythm that fed the burst ceiling. One constant, both call sites, and the line it logs says which one is running.
   */
  startAutoRun(intervalMs = SYNC_TICK_MS): void {
    if (!this.allowed) return;
    registerInstantSync(this.instant);
    if (this.autoRun || this.explicitDisconnect || (!this.session && !this.o.restoreSession)) return; // explicit disconnect/no grant: never arm; a dead session restores on tick
    // The pass gets its own timer, independent of the exchange tick: a tick that is gated, in flight for ten seconds or
    // backed off must never be the reason the pass stops running. The pass keeps its own five-minute gate, so this only
    // decides when to ask — and it asks whether or not the exchange touched anything.
    this.reconcileTimer ??= setInterval(() => { void this.autoReconcile().catch(() => undefined); }, 60_000);
    // Never let the pass's clock hold a Node process open: every smoke suite that builds this service would hang for ever
    // after its last check instead of exiting. In Electron the app's own windows keep the process alive anyway.
    (this.reconcileTimer as unknown as { unref?: () => void }).unref?.();
    this.autoRun = setInterval(() => {
      if (this.autoTickInFlight) return; // ticks never stack behind a slow exchange
      if (Date.now() < this.autoNextAt) return; // failure backoff (below)
      this.autoTickInFlight = true;
      // Event-driven: idle + listener live + verified + empty queue = zero
      // Firebase reads/writes. A local change nudges instantly; a peer change
      // arrives by listener push; only then is Firebase touched.
      void (async () => {
        const db = this.adb();
        const boot = await bootstrapStatus(db, 'pc').catch(() => null);
        const local = await localBootstrap(db).catch(() => null);
        const paired = !!local && feedMayStart({ state: local.state, generation: local.generation, deviceUid: local.device_uid, peerInstance: local.peer_instance, visible: true });
        const now = Date.now();
        if (this.allowed && !this.explicitDisconnect && boot?.state === 'verified' && paired && !this.watchLive
            && now - this.lastPresenceAt >= 60_000) {
          this.lastPresenceAt = now;
          const cfg = this.config();
          const shopId = await linkedShopId(db).catch(() => null);
          if (cfg && shopId) {
            await withDeviceClient(db, cfg, shopId, (client) =>
              refreshPeerPresence(db, client, 'pc', local?.peer_instance ?? null, now)).catch(() => undefined);
          }
        }
        const peerPending = Number((await db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'sync_peer_pending'").catch(() => null))?.value ?? 0);
        // One journal read a minute, whatever the listener claims: a live listener that delivers nothing must not be
        // able to freeze the pull (see shouldTouchFirebase).
        const catchupDue = Date.now() - Number((await db.get<{ value: string }>(
          "SELECT value FROM settings WHERE key = 'sync_listener_dead_catchup_at'").catch(() => null))?.value ?? 0) > 60_000;
        const gate = shouldTouchFirebase({
          verified: boot?.state === 'verified', listenerLive: this.watchLive,
          pending: await pendingCount(db).catch(() => 1), waiting: await waitingCount(db).catch(() => 0), peerPending, peerHasWork: peerPending > 0,
          conflicts: await openConflictCount(db).catch(() => 0),
          duplicates: 0, reconcileNeeded: !!boot?.reconciling, backupDue: false,
          pairingOrTransfer: boot?.state !== 'verified' || !!boot?.pairingCode,
          visible: true,
          paired,
          bootstrapState: boot?.state, peerKnown: !!local?.peer_instance, listenerDeadCatchupDue: catchupDue,
        });
        if (gate) await db.run(`INSERT INTO settings (key, value) VALUES ('sync_listener_dead_catchup_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, String(Date.now())).catch(() => undefined);
        if (gate) {
          const r = await this.run();
          if (r.failed > 0) throw new Error(r.skipped[0]?.why ?? 'exchange-incomplete');
        }
        // «المصالحة التلقائية»: fire and forget — it gates itself, and a pass must never hold the tick.
        void this.autoReconcile().catch(() => undefined);
        this.autoFailures = 0; this.autoNextAt = 0;
      })().catch(() => {
        // Backoff wired: consecutive auto-run failures space the next tick
        // 5s -> 15s -> 30s -> 60s. Instant nudges/manual runs still go now.
        this.autoNextAt = Date.now() + supervisorBackoffMs(this.autoFailures);
        this.autoFailures += 1;
      }).finally(() => { this.autoTickInFlight = false; });
    }, intervalMs);
    // In-app supervisor from launch: connection/session/queue/presence health,
    // self-heal with backoff; visible only when action/problem needs him.
    let pendingSince = 0; let lastPending = 0;
    this.supervisor ??= createSyncSupervisor({
      intervalMs: SUPERVISOR_INTERVAL_MS,
      probe: async () => {
        const db = this.adb();
        const pending = await pendingCount(db).catch(() => 0);
        if (pending > 0 && pending === lastPending) { if (!pendingSince) pendingSince = Date.now(); }
        else { pendingSince = pending > 0 ? Date.now() : 0; lastPending = pending; }
        const boot = await bootstrapStatus(db, 'pc').catch(() => null);
        const local = await localBootstrap(db).catch(() => null);
        const peerPending = Number((await db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'sync_peer_pending'").catch(() => null))?.value ?? 0);
        const peerAt = (await db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'sync_peer_at'").catch(() => null))?.value ?? null;
        const listenerHealth = this.watch?.health();
        const now = Date.now();
        const peerFeedQuiet = !!listenerHealth && listenerHealth.state === 'live' && this.peerFeedHealth({
          peerAt, lastExchangeAt: boot?.lastExchangeAt ?? null, listenerLastAt: listenerHealth.lastAt,
          delivered: listenerHealth.delivered, peerPending, now,
        });
        if (peerFeedQuiet) {
          this.peerFeedRebuildRequested = true;
          recordSyncDiag({ gate: 'listener', outcome: 'blocked', bootstrap: boot?.state,
            detail: `feed quiet while peer advanced; peerAt=${new Date(Date.parse(peerAt!)).toISOString()}; lastExchangeAt=${new Date(Date.parse(boot!.lastExchangeAt!)).toISOString()}` });
        }
        return {
          visible: true,
          paired: !!local && feedMayStart({ state: local.state, generation: local.generation, deviceUid: local.device_uid, peerInstance: local.peer_instance, visible: true }),
          bootstrapState: boot?.state ?? local?.state ?? null,
          watchRunning: !!this.watch?.running(), listenerHealthy: this.watch ? (!peerFeedQuiet && listenerHealth?.state !== 'error') : undefined, sessionAlive: !!this.session || (!!local?.device_uid && ['verified','bootstrapping','verifying'].includes(local.state)),
          explicitlyDisconnected: this.explicitDisconnect, pending,
          pendingStuckMs: pendingSince ? Date.now() - pendingSince : 0,
          peerOnline: boot?.peerOnline ?? null,
          conflicts: await openConflictCount(db).catch(() => 0),
          duplicates: (await openDuplicates(db).catch(() => [])).length,
          reconcileNeeded: !!boot?.reconciling,
          peerPending,
          waiting: await waitingCount(db).catch(() => 0),
          ...(await quotaSupervisorState(db, 'android').catch(() => ({ ackOutboxPending: false, frozenBatchPending: 0 }))),
        };
      },
      heal: async (actions) => {
        if (actions.includes('restore-session')) void this.ensureSession(true).catch(() => undefined); // never blocks exchange/reconcile below
        // Listener restart on the supervisor tick, independent of the exchange path:
        // a failed/stuck exchange must never leave a dead feed uncleaned.
        if (actions.includes('start-watch')) {
          const forceRestart = this.peerFeedRebuildRequested;
          this.peerFeedRebuildRequested = false;
          await this.ensureListener(undefined, forceRestart).catch(() => undefined);
        }
        if (actions.some((a) => a !== 'start-watch' && a !== 'restore-session')) {
          const r = await this.run();
          if (r.failed > 0) throw new Error(r.skipped[0]?.why ?? 'exchange-incomplete'); // supervisor backs off
        }
      },
    });
    void this.supervisor.tick().catch(() => undefined);
  }
  stopAutoRun(): void {
    this.instant.flush(); // supervisor close-flush: batch leaves before shutdown
    if (this.autoRun) { clearInterval(this.autoRun); this.autoRun = null; }
    this.supervisor?.stop(); this.supervisor = null;
  }
  autoRunning(): boolean { return this.autoRun !== null; }

  async run(): Promise<SyncRunResult> {
    if (!this.allowed) {
      // Halt without stopAutoRun(): its instant-flush would call run() again and spin.
      this.stopWatch();
      if (this.autoRun) { clearInterval(this.autoRun); this.autoRun = null; }
      this.supervisor?.stop(); this.supervisor = null;
      return { sent: 0, acknowledged: 0, received: 0, updated: 0, questions: 0, pending: 0, conflicts: 0, notices: 0, skipped: [], failed: 0, gate: 'not-allowed' };
    }
    if (this.explicitDisconnect) {
      // Owner disconnected (or sessions were wiped): refuse without exchanging and without
      // overwriting the «مفصول» problem the card is showing. Stray supervisor/instant ticks land here too.
      throw new AppError('CONFLICT', 'انتهت جلسة حساب Google على هذا الحاسوب، فتوقفت المزامنة. أعد ربط الحساب من بطاقة المزامنة لتستكمل من حيث توقفت.', 409);
    }
    if (this.running) return this.running;
    // Google has already refused today's allowance: asking again is what turned a spent quota into a storm.
    if (await quotaQuiet(this.adb()).catch(() => false)) {
      const until = await quotaQuietUntil(this.adb()).catch(() => 0);
      this.problem = { at: new Date().toISOString(), kind: 'skipped', message: failureText(new Error('429 quota exceeded')), detail: `quiet until ${new Date(until).toISOString()}` };
      return { sent: 0, acknowledged: 0, received: 0, updated: 0, questions: 0, pending: 0, conflicts: 0, notices: 0, skipped: [], failed: 0, gate: 'quota-quiet' };
    }
    this.lastAttemptAt = new Date().toISOString();
    const startedAt = Date.now();
    this.diag = { gate: 'start' };
    this.running = this.exchange()
      .then((r) => {
        this.last = { at: new Date().toISOString(), sent: r.sent, received: r.received, updated: r.updated, questions: r.questions, pending: r.pending };
        if (r.identity) { try { this.passReporter?.(identityLogLine(r.identity)); } catch { /* a log line never blocks a pass */ } }
        for (const f of r.refusals ?? []) {
          try { this.passReporter?.(`refused ${f.tbl}#${f.rowId} — ${f.conditions.length ? f.conditions.join(', ') : 'no condition in this list explains it'}`); } catch { /* same */ }
        }
        const outcome = r.containedErrors?.length && !r.publishFailed ? 'ok-with-errors' : r.failed > 0 ? 'failed' : 'ok';
        recordSyncDiag({ gate: this.diag.gate, outcome, sent: r.sent, received: r.received, ms: Date.now() - startedAt,
          error: r.containedErrors?.join(' | ') || r.skipped[0]?.why, bootstrap: this.diag.bootstrap, detail: this.diag.detail,
          closedWaiting: r.closedWaiting, openWaiting: r.openWaiting, waitingCandidates: r.waitingCandidates, waitingResolved: r.waitingResolved,
          shopId: this.diag.shopId, session: this.session !== null, listener: this.diag.listener });
        void clearQuotaQuiet(this.adb()).catch(() => undefined);
        if (r.skipped.length) this.problem = { at: new Date().toISOString(), kind: 'error', message: failureText(new Error(r.skipped[0]!.why)), detail: r.skipped[0]!.why };
        else { this.problem = null; try { this.o.onExchangeSuccess?.(); } catch { /* bookkeeping never blocks sync */ } }
        this.offlineStreak = 0;
        // Duplicate scan reads every repair: it used to run after EVERY 5s tick, which is a
        // full-table scan twelve times a minute through the synchronous driver — the program
        // felt heavy/hung. It only has new input when rows arrived, plus once per session
        // so the banner still shows on open.
        // The scan reads every repair through the synchronous driver. It runs only when a pass finished inside its
        // budget: a pass that overran already used the thread it shares with the window, and the scan can wait for the
        // next one — `duplicatesScanned` stays false, so it is not forgotten.
        if (Date.now() - startedAt <= PASS_BUDGET_MS && (r.received > 0 || !this.duplicatesScanned)) {
          this.duplicatesScanned = true;
          void detectDuplicates(this.adb()).catch(() => undefined);
        }
        return r;
      })
      .catch((e: unknown) => {
        // A transient network failure at startup (fetch_failed while the network/token warms
        // up) must not flash an error he then watches heal itself: the 5s tick retries, so
        // only surface offline failures after a short streak. Real errors surface at once.
        if (failureKind(e) === 'offline') {
          this.offlineStreak += 1;
          if (this.offlineStreak < 4) throw e;
        } else this.offlineStreak = 0;
        recordSyncDiag({ gate: this.diag.gate, outcome: 'blocked', ms: Date.now() - startedAt, error: failureDetail(e),
          bootstrap: this.diag.bootstrap, detail: this.diag.detail, shopId: this.diag.shopId, session: this.session !== null, listener: this.diag.listener });
        // `.catch` below is not an async function, so this cannot await: arm the window and let the write land on its own.
        if (isQuotaRefusal(e)) void noteQuotaRefusal(this.adb()).catch(() => 0);
        // A refused WRITE while reads still work is an identity refusal, not a network one: the rules allow only the uid
        // the control record names as this computer. Say which situation it is in his words, and stop retrying every ten
        // seconds — retrying with the same identity can never succeed, and a 403 storm is what hid this for two hours.
        if (/403|PERMISSION_DENIED|insufficient permissions/i.test(failureDetail(e))) {
          this.problem = { at: new Date().toISOString(), kind: 'error', message: 'الكتابة على السحابة مرفوضة من صلاحيات الحساب — بحدد السبب.', detail: `permission refused: ${failureDetail(e).slice(0, 200)}` };
          void this.identityState().then(({ branch, sentence }) => {
            this.problem = { at: new Date().toISOString(), kind: 'error', message: sentence, detail: `identity ${branch}` };
            // The verdict goes to the diagnostic recorder, which is what the log file and the export both read — the
            // export route has not been trustworthy tonight, so this line is the one that definitely ships.
            recordSyncDiag({ gate: 'identity', outcome: 'blocked', error: `${branch}: ${sentence}` });
          }).catch(() => undefined);
          this.autoNextAt = Date.now() + 5 * 60_000;
        } else {
          this.problem = { at: new Date().toISOString(), kind: 'error', message: failureText(e), detail: failureDetail(e) };
        }
        throw e;
      })
      .finally(() => { this.running = null; });
    return this.running;
  }

  /** The start could not even begin (no readable Google link). Recorded so the card says it: a silent skip is not acceptable. */
  noteSkipped(message: string): void {
    this.problem = { at: new Date().toISOString(), kind: 'skipped', message };
  }

  /**
   * The queue, when the build carries a Firebase config with the shop account. Until then the Drive path runs exactly as it
   * does today: the switch is a config, not a flag in the code, so the same build can be tested both ways.
   */
  private async viaFirestore(): Promise<SyncRunResult | null> {
    const cfg = this.config();
    // Every gate below used to `return null`, which became the generic «انتهت جلسة حساب Google» and was then hidden by
    // the pairing guard, so the card stayed on «جارٍ المزامنة» with nothing happening. Each gate now says which one it
    // is, in words he can act on, and none of these sentences matches the session wording that guard suppresses.
    this.diag = { gate: 'config' };
    if (!cfg) throw new AppError('CONFLICT', 'المزامنة غير مهيأة في هذه النسخة.', 409);
    const db = this.adb();
    // Verified pairing speaks as this installation's device identity; the
    // Google shop session only names/claims the shop. A dead Google grant
    // must never strand a phone change already queued for this computer.
    let shopId: string | null = this.session?.shopId() ?? null;
    if (this.session) await this.ensureClaimed(cfg);
    else {
      const local = await localBootstrap(db).catch(() => null);
      this.diag = { gate: 'pairing', bootstrap: local?.state, detail: local?.detail ?? null, shopId: !!local?.shop_id };
      if (!local || !['bootstrapping','verifying','verify-failed','verified'].includes(local.state))
        throw new AppError('CONFLICT', 'هذا الحاسوب غير مربوط بالهاتف، فلم تبدأ المزامنة. اربط الهاتف من بطاقة المزامنة.', 409);
      shopId = await linkedShopId(db).catch(() => null) ?? local.shop_id;
      if (shopId && !(await linkedShopId(db).catch(() => null))) await linkShop(db, shopId).catch(() => undefined);
      if (!shopId) throw new AppError('CONFLICT', 'لم يكتمل تعريف الحساب على هذا الحاسوب، فلم تبدأ المزامنة. اربط حساب Google من بطاقة المزامنة ثم أعد المحاولة.', 409);
      this.diag = { ...this.diag, gate: 'identity', shopId: true };
    }
    if (!shopId) throw new AppError('CONFLICT', 'لم يكتمل تعريف الحساب على هذا الحاسوب، فلم تبدأ المزامنة.', 409);
    this.diag = { ...this.diag, gate: 'exchange', shopId: true, listener: this.watchLive ? 'live' : this.watch?.health().state ?? 'none' };
    let summary: Awaited<ReturnType<typeof firestoreExchange>>;
    try {
      summary = await withDeviceClient(db, cfg, shopId, (client, identity) =>
        firestoreExchange(db, { role: 'pc', client, deviceUid: identity.uid, listenerLive: this.watchLive,
          ...(this.o.dashboard ? { headlineFigures: async () => {
            const d = await this.o.dashboard!();
            return { profit: d.treasury.profit ?? d.treasury.monthProfit, drawer: d.treasury.capital, stockValue: d.stock.inventoryValue, customerRemaining: d.repairs.outstanding, supplierDue: d.suppliers.outstanding };
          } } : {}),
        }));
    } finally {
      // Listener (re)attach is independent of exchange success: a failed
      // exchange must never leave a dead feed unrestarted.
      await this.ensureListener(cfg).catch(() => undefined);
    }
    // pruning is housekeeping, not sync: every 5 minutes is plenty, not every 5s tick
    if (Date.now() - this.lastPruneAt > 300_000) {
      this.lastPruneAt = Date.now();
      await pruneRecent(db);
      void pruneQueue(db).catch(() => undefined);
    }
    return await this.queueResult(db, summary);
  }

  /**
   * Clean up + restart a dead listener in EVERY bootstrap state (unpaired/fenced/
   * verify-failed included), on the supervisor's 5s tick and after exchanges alike.
   * Applying stays fenced inside the listener; a dead object must never freeze sync.
   */
  private listenerStarting: Promise<void> | null = null;
  async ensureListener(cfgIn?: FirestoreConfig, forceRestart = false): Promise<void> {
    this.listenerStarting ??= this.ensureListenerOnce(cfgIn, forceRestart).finally(() => { this.listenerStarting = null; });
    return this.listenerStarting;
  }
  private async ensureListenerOnce(cfgIn?: FirestoreConfig, forceRestart = false): Promise<void> {
    const cfg = cfgIn ?? this.config();
    if (!cfg) { this.watchWhy = 'no-config'; return; }
    if (forceRestart && this.watch) {
      const old = this.watch;
      this.watch = null; this.watchLive = false; this.listenerNextAt = 0;
      await old.stop().catch(() => undefined);
    }
    const local0 = await localBootstrap(this.adb()).catch(() => null);
    const paired = !!local0 && feedMayStart({ state: local0.state, generation: local0.generation, deviceUid: local0.device_uid, peerInstance: local0.peer_instance, visible: true });
    const recovery = listenerRecovery(local0?.state, this.watch?.health().state, { visible: true, paired });
    if (recovery === 'none') return;
    if (recovery === 'cleanup' || recovery === 'cleanup-restart') {
      this.watchError = this.watch!.health().reason;
      await this.stopWatch();
      this.listenerNextAt = Date.now() + SUPERVISOR_INTERVAL_MS;
      this.listenerRebuilds += 1;
      return; // next supervisor tick (5s) re-attaches; never coupled to an exchange
    }
    if (Date.now() < this.listenerNextAt) return;
    const db = this.adb();
    const local = await localBootstrap(db).catch(() => null);
    // Identity: reuse the signed-in Firebase app/session as-is. The stored
    // sessionToken is a FIREBASE id token and must never be fed to
    // GoogleAuthProvider.credential() (that was the dead Windows listener).
    if (!this.sessionApp && !this.o.listen) { this.watchWhy = 'no-session'; return; }
    if (!local || !feedMayStart({ state: local.state, generation: local.generation, deviceUid: local.device_uid, peerInstance: local.peer_instance, visible: true })) return; // before pairing: no feed
    if (!local.peer_instance) return; // no peer journal yet: nothing to listen to
    this.watch = await (this.o.listen ?? listenQueue)({ config: cfg, db, device: this.o.device, peers: ['android'], app: this.sessionApp, idToken: null, onApplied: () => this.instant.nudge(), onHealth: (state) => { this.watchLive = state === 'live'; } })
      .catch((e: unknown) => { this.watchWhy = 'sdk'; this.watchError = failureText(e); return null; });
    if (this.watch) { this.watchWhy = null; this.watchError = null; this.listenerRebuilds = 0; }
    else this.listenerNextAt = Date.now() + SUPERVISOR_INTERVAL_MS;
  }

  /** Stops the listener (program closing). Nothing is lost: the cursor is where it was. */
  stopWatch(): void {
    void this.watch?.stop();
    this.watch = null;
    this.watchLive = false;
  }

  /**
   * Where a pass line goes. The engine runs on its own thread, so its words cannot be written by the process that owns
   * the log file: the worker hands this to its transport, which posts it to the host, which writes it. A callback rather
   * than a polled getter, because polling a proxied method every five seconds is itself a call on the worker.
   */
  private passReporter: ((text: string) => void) | null = null;
  setPassReporter(fn: ((text: string) => void) | null): void { this.passReporter = fn; }

  private async queueResult(db: NodeADb, summary: Awaited<ReturnType<typeof firestoreExchange>>): Promise<SyncRunResult> {
    const applied = summary.applied;
    // summary.failed (head publish denial etc.) and contained step errors
    // surface exactly like Android: counted, named in skipped for the
    // problem line (failureText sanitises it for the card), raw detail in
    // the local log only. Dropping them made a wedged queue look healthy.
    const failed = summary.failed.length + summary.errors.length;
    if (failed > 0) {
      const detail = [
        ...summary.failed.map((f) => `publish ${f.tbl}#${f.rowId}: ${f.why}`),
        ...summary.errors,
      ].join(' | ');
      // Persisted locally for diagnosis; raw detail never reaches the card.
      await db.run(`INSERT INTO settings (key, value) VALUES ('sync_last_exchange_error', ?)
                    ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        `${new Date().toISOString()} ${detail}`.slice(0, 2000)).catch(() => undefined);
      console.warn('[sync] exchange incomplete:', [
        ...summary.failed.map((f) => `publish ${f.tbl}#${f.rowId}: ${f.why}`),
        ...summary.errors,
      ].join(' | '));
    }
    return {
      sent: summary.sent,
      acknowledged: summary.acknowledged,
      received: summary.received,
      updated: sum(applied?.updated),
      questions: applied?.conflicts.length ?? 0,
      pending: await pendingCount(db),
      conflicts: await openConflictCount(db),
      notices: await openNoticeCount(db),
      skipped: [
        ...summary.failed.map((f) => ({ tbl: f.tbl, remoteId: f.rowId, why: f.why })),
        ...summary.errors.map((why) => ({ tbl: '__exchange__', remoteId: 0, why })),
        ...(applied?.skipped ?? []).map((s) => ({ tbl: s.tbl, remoteId: s.remoteId, why: s.why })),
      ],
      failed,
      containedErrors: summary.errors,
      publishFailed: summary.failed.length,
      ...(summary.identity ? { identity: { ...summary.identity, failing: [...summary.identity.failing] } } : {}),
      gate: 'exchange', state: summary.state, detail: summary.detail,
      ...(summary.failed.length ? { refusals: summary.failed.map((f) => ({ tbl: f.tbl, rowId: f.rowId, conditions: [...(f.conditions ?? [])] })) } : {}),
      ...(summary.waitingClose ? {
        closedWaiting: summary.waitingClose.closed,
        openWaiting: summary.waitingClose.openCandidates,
        waitingCandidates: summary.waitingClose.candidates,
        waitingResolved: summary.waitingClose.resolvedCandidates,
      } : {}),
    };
  }

  private async exchange(): Promise<SyncRunResult> {
    // Verified device identity exchanges without Google. Only an unpaired
    // computer waits (bounded) for the shop session that names/claims it.
    const local0 = await localBootstrap(this.adb()).catch(() => null);
    if (local0?.device_uid && ['verified','bootstrapping','verifying'].includes(local0.state)) void this.ensureSession(true).catch(() => false);
    else await this.ensureSession(true).catch(() => false);
    let queued: SyncRunResult | null = null;
    try {
      queued = await this.viaFirestore();
    } catch (e) {
      if (failureKind(e) !== 'session') throw e;
      // One automatic session recovery + retry inside the same tick, so a
      // transient dead token never becomes a re-link warning on the card.
      this.sessionDied();
      await this.ensureSession(true).catch(() => false);
      queued = await this.viaFirestore();
    }
    if (queued) return queued;
    throw new AppError('CONFLICT', 'انتهت جلسة حساب Google على هذا الحاسوب، فتوقفت المزامنة. أعد ربط الحساب من بطاقة المزامنة لتستكمل من حيث توقفت.', 409);
  }

  /** Show a pairing code for a new phone. The old phone is fenced the moment the code appears. */
  async startPairing(): Promise<{ code: string; expiresAt: string }> {
    this.assertAllowed();
    const cfg = this.config();
    await this.ensureSession(true).catch(() => false); // never show a code approval can never honour
    if (!this.session || !cfg) throw new AppError('CONFLICT', 'انتهت جلسة حساب Google على هذا الحاسوب. أعد ربط الحساب من بطاقة المزامنة، ثم اعرض كود الربط.', 409);
    await this.ensureClaimed(cfg);
    const db = this.adb();
    return await withDeviceClient(db, cfg, this.session.shopId(), (client) => startPairing(db, client));
  }

  /** Recovery after a format: shop account + the offline code rotates authority to this computer. */
  async recover(code: string): Promise<{ generation: number }> {
    this.assertAllowed();
    const cfg = this.config();
    await this.ensureSession(true).catch(() => false);
    if (!this.session || !cfg) throw new AppError('CONFLICT', 'انتهت جلسة حساب Google على هذا الحاسوب. أعد ربط الحساب من بطاقة المزامنة، ثم حاول الاسترجاع مرة أخرى.', 409);
    const db = this.adb();
    await linkShop(db, this.session.shopId());
    const identity = await deviceIdentity(db, cfg);
    const out = await recoverShop(db, this.session, identity.uid, code);
    this.claimed = true;
    return { generation: out.generation };
  }

  async confirmRecoverySaved(): Promise<{ ok: true }> {
    await confirmRecoverySaved(this.adb());
    return { ok: true };
  }

  /** The clear log: values that lost, with both sides. A line to read, never a blocking question. */
  async review(): Promise<ReviewEntry[]> {
    return await openReview(this.adb());
  }
  async reviewResolve(id: number, choice: 'kept' | 'lost'): Promise<{ resolved: true }> {
    const out = await resolveReviewChoice(this.adb(), id, choice);
    this.instant.nudge();
    return out;
  }
  async reviewSeen(): Promise<{ seen: number }> {
    return { seen: await markReviewSeen(this.adb()) };
  }

  async compareResendCreate(): Promise<CompareSessionView> {
    return this.withCompareClient((db, client) => createCompareSession(db, client, this.o.device as 'pc' | 'android'));
  }

  async compareResendRead(sessionId: string): Promise<CompareSessionView> {
    return this.withCompareClient((db, client) => readCompareSession(db, client, this.o.device as 'pc' | 'android', sessionId));
  }

  async compareResendPublish(sessionId: string): Promise<CompareSessionView> {
    return this.withCompareClient((db, client) => publishCompareResponse(db, client, this.o.device as 'pc' | 'android', sessionId));
  }

  /**
   * «المصالحة التلقائية»: one bounded pass, on the ordinary tick. It does nothing unless the peer is online, both queues
   * are empty, the peer's digest is fresh and the last pass is older than the interval — see core/sync/autoReconcile.
   */
  async autoReconcile(): Promise<ReconcileResult> {
    const db = this.adb();
    // The tick calls this every few seconds; the pass itself runs on its own interval, and no client is built for a no-op.
    const last = Number((await db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'sync_auto_reconcile_status_at'").catch(() => null))?.value ?? 0);
    if (last && Date.now() - last < 5 * 60_000) return { repaired: 0, incoming: 0, unresolved: await unresolvedFromStore(db), skipped: 'throttled' };
    const cfg = this.o.firebase?.();
    const local = await localBootstrap(db).catch(() => null);
    // A pass that cannot run still says why in its record. It used to return in silence, so the diagnostics showed the last
    // pass that DID run and nothing about the ones that stopped happening — a stranded «bootstrapping» looked like a pass
    // that simply never fired again.
    if (!cfg || !local || local.state !== 'verified') {
      await recordPassGate(db, 'peer-offline', local?.generation ?? 0).catch(() => undefined);
      return { repaired: 0, incoming: 0, unresolved: [], skipped: 'peer-offline' };
    }
    const shopId = await linkedShopId(db).catch(() => null) ?? local.shop_id;
    if (!shopId) {
      await recordPassGate(db, 'peer-offline', local.generation).catch(() => undefined);
      return { repaired: 0, incoming: 0, unresolved: [], skipped: 'peer-offline' };
    }
    return withDeviceClient(db, cfg, shopId, (client) => autoReconcile(db, client, this.o.device as 'pc' | 'android', local.generation));
  }

  /** What the automatic pass could not resolve, for the card. Empty is the normal answer. */
  async reconcileUnresolved(): Promise<Array<{ tbl: string; count: number }>> { return unresolvedFromStore(this.adb()); }

  async compareResendRows(rows: Array<{ tbl: string; rowUid: string }>): Promise<{ reJournaled: number }> {
    const count = await reJournalOwnedRows(this.adb(), rows);
    return { reJournaled: count };
  }

  private async withCompareClient<T>(work: (db: ADb, client: FirestoreClient) => Promise<T>): Promise<T> {
    const db = this.adb();
    const cfg = this.o.firebase?.();
    if (!cfg) throw new AppError('CONFLICT', 'المزامنة غير مهيأة في هذه النسخة.', 409);
    const local = await localBootstrap(db);
    const shopId = await linkedShopId(db).catch(() => null) ?? local.shop_id;
    if (!shopId || local.state !== 'verified') throw new AppError('CONFLICT', 'المقارنة تحتاج جهازين مربوطين ومكتملين.', 409);
    return withDeviceClient(db, cfg, shopId, (client) => work(db, client));
  }

  /**
   * Which identity situation this computer is in, decided from what it holds locally and the control record it can still
   * read. Reads keep working when writes are refused, which is exactly the state that made 1 Jan unreadable for two
   * hours: every attempt was a 403 and nothing said whose identity the server expected.
   */
  async identityState(): Promise<{ branch: IdentityBranch; sentence: string }> {
    const db = this.adb();
    const setting = async (k: string): Promise<string | null> =>
      (await db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', k).catch(() => null))?.value ?? null;
    const local = await localBootstrap(db).catch(() => null);
    let controlPcUid: string | null = null;
    try {
      const cfg = this.o.firebase?.() ?? null;
      const shopId = (await linkedShopId(db).catch(() => null)) ?? local?.shop_id ?? null;
      if (cfg && shopId) {
        const control = await withDeviceClient(db, cfg, shopId, (client) => readControl(client));
        controlPcUid = control ? control.pcUid : null;
      }
    } catch { controlPcUid = null; }
    const branch = identityBranch({
      controlPcUid,
      deviceUid: await setting('sync_device_uid'),
      previousUid: (await setting('sync_device_uid_prev')) ?? local?.device_uid ?? null,
      shopUid: local?.shop_id ?? (await linkedShopId(db).catch(() => null)),
    });
    return { branch, sentence: identitySentence(branch) };
  }

  /** Read-only local queue facts for the diagnostics export, queried inside the open SQLCipher connection. */
  async diagnosticsFacts(): Promise<string> {
    return syncDiagFacts(this.adb());
  }

  /**
   * What the export is: which program, which build, which side of the pair, which sync instance, and when it was taken.
   * Read from this device, so a file that reaches someone else can be traced back to the build it came from.
   */
  async diagnosticsHeader(): Promise<string> {
    const db = this.adb();
    const instance = await ensureInstance(db).catch(() => 'غير معروف');
    // The comparison the 403 on 1 Jan needed and this file did not carry: the generation and the instance the SERVER
    // holds, beside the ones this device holds. A mismatch is now visible in the export itself instead of needing his
    // console and a second round of questions.
    const local = await localBootstrap(db).catch(() => null);
    let controlGeneration: number | null = null;
    let controlPcInstance: string | null = null;
    let controlRead = 'لم تُقرأ';
    let controlIdentityMatches: boolean | null = null;
    try {
      const cfg = this.o.firebase?.() ?? null;
      const shopId = (await linkedShopId(db).catch(() => null)) ?? local?.shop_id ?? null;
      if (cfg && shopId) {
        const control = await withDeviceClient(db, cfg, shopId, (client) => readControl(client));
        if (control) {
          controlGeneration = control.generation;
          controlPcInstance = control.pcInstance;
          controlRead = 'تمت';
          // The one comparison that decides a 403 on every write: the rules allow the computer to write only when the
          // token's uid IS the uid in the control record. A verdict, never the ids.
          const me = await deviceIdentity(db, cfg);
          controlIdentityMatches = !!control.pcUid && control.pcUid === me.uid;
        } else controlRead = 'السجل غير موجود';
      } else controlRead = 'لا يوجد إعداد أو محل مربوط';
    } catch (e) {
      controlRead = `فشلت: ${failureDetail(e).slice(0, 120)}`;
    }
    return diagHeaderText({
      app: 'Fix Manager',
      version: process.env.APP_VERSION ?? 'غير معروف',
      role: 'الكمبيوتر',
      instance,
      system: `${process.platform} ${process.version}`,
      takenAt: new Date().toISOString(),
      localGeneration: local?.generation ?? null,
      localInstance: instance,
      controlGeneration,
      controlPcInstance,
      controlRead,
      controlIdentityMatches,
    });
  }

  /**
   * «مقارنة الجهازين»: this device's own numbers, table by table, next to the five figures the home screen shows.
   *
   * He read two different sets of money off his two screens and nothing could say which table was short. The duplicate count
   * is the part that separates «never arrived» from «arrived twice», which need opposite fixes.
   */
  async attention() {
    const db = this.adb();
    return {
      rejected: (await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM sync_conflict WHERE resolved_at IS NULL AND reason = 'rejected'"))?.n ?? 0,
      filtered: (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_report WHERE seen_at IS NULL'))?.n ?? 0,
      dropped: await droppedCount(db) + await suspectCount(db),
    };
  }

  async headlineMismatches() {
    return storedFigureMismatches(this.adb());
  }

  async compare(month?: string): Promise<ComparePayload> {
    const db = this.adb();
    const d = this.o.dashboard ? await this.o.dashboard(month).catch(() => null) : null;
    return {
      device: this.o.device, at: new Date().toISOString(), month: month ?? 'current',
      tables: await tableCounts(db), owing: await owingCustomers(db),
      queue: {
        pending: await pendingCount(db), conflicts: await openConflictCount(db), notices: await openNoticeCount(db),
        waiting: await waitingCount(db),
        dropped: await droppedCount(db) + await suspectCount(db),
        rejected: (await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM sync_conflict WHERE resolved_at IS NULL AND reason = 'rejected'"))?.n ?? 0,
      },
      money: d
        ? { profit: d.treasury.monthProfit, drawer: d.treasury.capital, stockValue: d.stock.inventoryValue, customerRemaining: d.repairs.outstanding, supplierDue: d.suppliers.outstanding }
        : { profit: 0, drawer: 0, stockValue: 0, customerRemaining: 0, supplierDue: 0 },
    };
  }

  /** What moved between the two devices lately, newest first: the answer to "is sync actually working?". */
  /**
   * The same repair entered on both devices. Looked for on every read, because the pair can appear at any exchange, and
   * answered pairs are never raised again.
   */
  /**
   * L9: this used to run the whole scan on every read, and the card polls the list — a shop with twenty thousand repairs paid
   * for a full pass every few seconds. The scan now runs once per exchange (see run()), and this only reads what it found.
   */
  async duplicates(): Promise<DuplicatePair[]> {
    return openDuplicates(this.adb());
  }

  async recent(limit?: number): Promise<RecentChange[]> {
    return recentChanges(this.adb(), limit);
  }

  async conflicts(): Promise<SyncConflictDto[]> {
    const rows = await openConflicts(this.adb());
    return rows.map((c) => ({
      id: c.id, tbl: c.tbl, remoteId: c.remoteId, localId: c.localId, reason: c.reason, at: c.at,
      detail: c.detail, peer: c.peer,
      fields: c.fields.length || c.reason === 'rejected' ? c.fields : differingFields(c.localRow, null),
      // a refused row has no local copy: it is named by the values that arrived
      label: labelOf(c.tbl, (c.localRow ?? c.remoteRow) as Record<string, unknown> | null),
    }));
  }

  /** What the exchange returned rather than applied: a movement that lost, in his words. A line to read, not a question. */
  async reports(): Promise<Array<{ id: number; tbl: string; remoteId: number; peer: string | null; detail: string; at: string }>> {
    return await openReports(this.adb());
  }

  async reportsSeen(): Promise<{ seen: number }> {
    return { seen: await markReportsSeen(this.adb()) };
  }

  async reportCount(): Promise<number> {
    return await openReportCount(this.adb());
  }

  async notices(): Promise<SyncNoticeDto[]> {
    const rows = await openNotices(this.adb());
    const db = this.adb();
    const out: SyncNoticeDto[] = [];
    for (const n of rows) {
      const row = n.localId ? await db.get<Record<string, unknown>>(`SELECT * FROM "${n.tbl}" WHERE id = ?`, n.localId) : undefined;
      out.push({ id: n.id, tbl: n.tbl, remoteId: n.remoteId, localId: n.localId, at: n.at, label: labelOf(n.tbl, row ?? null) });
    }
    return out;
  }

  async resolveConflict(id: number, choice: 'local' | 'remote' | 'dropped'): Promise<{ resolved: true }> {
    await resolveConflict(this.adb(), id, choice);
    return { resolved: true };
  }

  /** The payments the exchange recognised as one and did not count twice. */
  async dropped(): Promise<SyncDroppedDto[]> {
    const db = this.adb();
    const rows: DroppedPayment[] = await openDropped(db);
    const out: SyncDroppedDto[] = [];
    for (const d of rows) {
      // the row it belongs to, named the way he knows it («MB-0001», «مورد النور»)
      const parent = d.tbl === 'repair_payments'
        ? await db.get<Record<string, unknown>>('SELECT device_code, code_prefix, code_number FROM repairs WHERE id = ?', Number(d.row.repair_id ?? 0))
        : await db.get<Record<string, unknown>>('SELECT name FROM suppliers WHERE id = ?', Number(d.row.supplier_id ?? 0));
      const label = d.tbl === 'repair_payments'
        ? labelOf('repairs', parent ?? null)
        : labelOf('suppliers', parent ?? null);
      out.push({
        id: d.id, kind: 'folded', tbl: d.tbl, at: d.at, amount: Number(d.row.amount ?? 0), label,
        note: typeof d.row.note === 'string' ? d.row.note : null,
      });
    }
    // two payments that MIGHT be one: information only, both times, nothing changed
    for (const s2 of await openSuspects(db)) {
      const parent = s2.tbl === 'repair_payments'
        ? await db.get<Record<string, unknown>>('SELECT device_code, code_prefix, code_number FROM repairs WHERE id = (SELECT repair_id FROM repair_payments WHERE id = ?)', s2.localId)
        : await db.get<Record<string, unknown>>('SELECT name FROM suppliers WHERE id = (SELECT supplier_id FROM supplier_payments WHERE id = ?)', s2.localId);
      out.push({
        id: s2.id, kind: 'suspect', tbl: s2.tbl, at: s2.at, amount: s2.amount,
        label: labelOf(s2.tbl === 'repair_payments' ? 'repairs' : 'suppliers', parent ?? null),
        note: null, aAt: s2.aAt, bAt: s2.bAt,
      });
    }
    return out;
  }

  /** «دي دفعتين»: the note closes and nothing else happens — no payment touched, no total moved. */
  async dismissSuspect(id: number): Promise<{ dismissed: true }> {
    return await dismissSuspect(this.adb(), id);
  }

  /** «دي كانت دفعة تانية»: recorded again as its own payment, through the same path a typed payment takes. */
  async restoreDropped(id: number): Promise<{ createdId: number }> {
    const add = this.o.addPayment;
    if (!add) throw new AppError('CONFLICT', 'هذا الإجراء غير متاح في هذا الإصدار.', 409);
    return await restoreDropped(this.adb(), id, async (a) => {
      if (a.tbl !== 'repair_payments') return null;      // a supplier payment goes through its own screen
      const id2 = await add(a.repairId, { amount: a.amount, note: a.note, paidAt: new Date().toISOString() });
      return typeof id2 === 'number' ? id2 : null;
    });
  }

  async resolveNotice(id: number, choice: 'deleted-here' | 'kept'): Promise<{ resolved: true }> {
    await resolveNotice(this.adb(), id, choice);
    return { resolved: true };
  }
}
