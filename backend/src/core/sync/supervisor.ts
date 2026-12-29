/**
 * In-app sync supervisor: the monitor lives inside the code and runs from
 * launch, on every page and in the background. It watches connection health,
 * a stuck queue, session death, presence flapping, pending merge/conflict
 * decisions and reconcile need, and heals what it can by itself (restart the
 * watch, re-run the exchange with backoff, restore the session) — visible to
 * the customer only when an action or a real problem needs him. Log lines are
 * formal Arabic.
 */
export interface SupervisorSnapshot {
  watchRunning: boolean;
  /** false = listener object exists but is dead/error: rebuild it, never call that running */
  listenerHealthy?: boolean;
  sessionAlive: boolean;
  explicitlyDisconnected: boolean;
  pending: number;
  peerPending?: number;
  waiting?: number;
  /** ms since the oldest pending change stopped moving; 0 when queue empty */
  pendingStuckMs: number;
  peerOnline: boolean | null;
  conflicts: number;
  duplicates: number;
  reconcileNeeded: boolean;
  /** quota supervision (owner): ack waiting to leave, frozen batch, flush due, acked-but-unpruned */
  ackOutboxPending?: boolean;
  frozenBatchPending?: number;
  flushDue?: boolean;
  pruneDue?: boolean;
  /** false = app hidden: cleanup only, zero Firebase calls/arrivals until shown */
  visible?: boolean;
  /** false = no pairing evidence yet: feed/exchange must not start */
  paired?: boolean;
  bootstrapState?: string | null;
}
export type SupervisorAction =
  | 'start-watch' | 'restore-session' | 'run-exchange' | 'trigger-reconcile'
  | 'show-conflict' | 'show-duplicate' | 'flush-queue' | 'flush-ack' | 'recover-batch' | 'prune-acked' | 'none';
export interface SupervisorVerdict { actions: SupervisorAction[]; log: string[]; healthy: boolean }

export const STUCK_QUEUE_MS = 60_000;
/** Supervisor cadence: a dead listener is rebuilt on this tick, independently of any exchange. */
export const SUPERVISOR_INTERVAL_MS = 5_000;
/** A quiet-but-live feed is rebuilt only after sustained heartbeat movement and two probes: slow reads should not churn Firestore listeners. */
export const PEER_FEED_QUIET_MS = 120_000;
/** A silent-feed rebuild is rate-limited so a permanently dead listener cannot churn all session. */
export const PEER_FEED_REBUILD_COOLDOWN_MS = 10 * 60_000;

export interface PeerFeedProbe {
  peerAt: string | null;
  lastExchangeAt: string | null;
  listenerLastAt: string | null;
  delivered: number;
  peerPending: number;
  now?: number;
}

/**
 * True only after the peer heartbeat keeps advancing for two minutes while the
 * feed delivers no rows and the peer reports no unacked journal work. A slow
 * or idle peer must not churn the listener. Call once per supervisor probe.
 */
export function createPeerFeedHealthGuard(): (probe: PeerFeedProbe) => boolean {
  let quietSince = 0;
  let quietDelivered = -1;
  let lastPeerAt = '';
  let probes = 0;
  let heartbeatAdvances = 0;
  return (p) => {
    const peerMs = p.peerAt ? Date.parse(p.peerAt) : NaN;
    const exchangeMs = p.lastExchangeAt ? Date.parse(p.lastExchangeAt) : NaN;
    const listenerMs = p.listenerLastAt ? Date.parse(p.listenerLastAt) : 0;
    // «Feed quiet» must mean the peer has rows waiting for us and our feed delivered none of them. It used to require
    // peerPending === 0, so a shop where nothing moved at all — the normal state — looked like a dead feed every time the
    // peer's heartbeat advanced past our last real exchange, and the app rebuilt a healthy listener over and over.
    const condition = Number.isFinite(peerMs) && Number.isFinite(exchangeMs) && peerMs > exchangeMs
      && listenerMs < peerMs && p.peerPending > 0;
    const reset = (): void => { quietSince = 0; quietDelivered = -1; lastPeerAt = ''; probes = 0; heartbeatAdvances = 0; };
    if (!condition) { reset(); return false; }
    const now = p.now ?? Date.now();
    if (!quietSince || p.delivered !== quietDelivered) {
      quietSince = now;
      quietDelivered = p.delivered;
      lastPeerAt = p.peerAt!;
      probes = 1;
      heartbeatAdvances = 0;
      return false;
    }
    probes += 1;
    if (Date.parse(p.peerAt!) > Date.parse(lastPeerAt)) {
      heartbeatAdvances += 1;
      lastPeerAt = p.peerAt!;
    }
    return probes >= 2 && heartbeatAdvances >= 1 && now - quietSince >= PEER_FEED_QUIET_MS;
  };
}

/** Add a ten-minute cooldown to the sustained quiet-feed predicate. */
export function createPeerFeedRestartGuard(): (probe: PeerFeedProbe) => boolean {
  const quiet = createPeerFeedHealthGuard();
  let lastRestartAt: number | null = null;
  return (probe) => {
    if (!quiet(probe)) return false;
    const now = probe.now ?? Date.now();
    if (lastRestartAt !== null && now - lastRestartAt < PEER_FEED_REBUILD_COOLDOWN_MS) return false;
    lastRestartAt = now;
    return true;
  };
}

/**
 * Listener recovery is state-independent: unpaired/fenced/verify-failed must still
 * clean up a dead feed and restart it (applying stays fenced by listenerMayApply),
 * otherwise the dead object freezes sync and the last-success line forever.
 */
export function listenerRecovery(state: string | null | undefined, health: 'attaching' | 'live' | 'error' | null | undefined,
  gate: { visible?: boolean; paired?: boolean } = {}): 'cleanup-restart' | 'cleanup' | 'restart' | 'none' {
  void state; // cleanup is state-independent; restart is visibility/pairing-gated
  const mayRestart = gate.visible !== false && gate.paired !== false;
  if (health === 'error') return mayRestart ? 'cleanup-restart' : 'cleanup';
  if (!health) return mayRestart ? 'restart' : 'none';
  return 'none';
}
/** Feed may start only with pairing evidence, and only while visible. Unpaired needs a recorded
 * device identity (post-replace authorised bootstrap adoption); fenced/verify-failed need a
 * generation plus device/peer identity. Applying remains fenced by listenerMayApply. */
export function feedMayStart(a: { state?: string | null; generation?: number | null; deviceUid?: string | null;
  peerInstance?: string | null; visible?: boolean }): boolean {
  if (a.visible === false) return false;
  if (['pairing', 'bootstrapping', 'verifying', 'verified'].includes(a.state ?? '')) return true;
  if (a.state === 'unpaired') return !!a.deviceUid;
  if (a.state === 'fenced' || a.state === 'verify-failed')
    return (a.generation ?? 0) > 0 && !!(a.deviceUid || a.peerInstance);
  return false;
}
/** Customer wording: a dead direct feed is not a failed exchange — the 5s exchange may still be running. */
export const LISTENER_DOWN_LINE = 'الاتصال المباشر متوقف مؤقتًا، وستستمر المحاولة تلقائيًا.';
export const EXCHANGE_FAILED_PREFIX = 'لم تكتمل آخر محاولة مزامنة';

export function supervise(s: SupervisorSnapshot, attempt = 0): SupervisorVerdict {
  const actions: SupervisorAction[] = [];
  const log: string[] = [];
  if (s.explicitlyDisconnected) {
    return { actions: ['none'], log: ['المزامنة متوقفة بطلب المستخدم.'], healthy: true };
  }
  const mayTouch = s.visible !== false && s.paired !== false;
  if (!mayTouch) {
    // Hidden / before pairing: a dead listener is cleaned up locally, but no
    // session restore, exchange, flush or arrival touches Firebase.
    if (s.listenerHealthy === false) actions.push('start-watch');
    if (s.conflicts > 0) actions.push('show-conflict');
    if (s.duplicates > 0) actions.push('show-duplicate');
    return { actions: actions.length ? actions : ['none'], log: ['المزامنة تنتظر ظهور التطبيق واكتمال الربط.'], healthy: actions.length === 0 };
  }
  if (!s.sessionAlive) { actions.push('restore-session'); log.push('جارٍ استعادة جلسة الحساب تلقائيًا.'); }
  if (!s.watchRunning || s.listenerHealthy === false) { actions.push('start-watch'); log.push('جارٍ إعادة تشغيل مراقبة المزامنة.'); }
  // Dead-listener catch-up exchange only once verified; in fenced/verify-failed/
  // unpaired the listener restarts passively and idle quota stays zero.
  if (s.listenerHealthy === false && (s.bootstrapState === undefined || s.bootstrapState === 'verified') && !actions.includes('run-exchange')) { actions.push('run-exchange'); log.push('جارٍ استلام تغييرات الجهاز الآخر الآن.'); }
  if (s.flushDue && s.pending > 0) { actions.push('flush-queue'); log.push('جارٍ إرسال العمليات المعلقة الآن.'); }
  if (s.ackOutboxPending) { actions.push('flush-ack'); log.push('جارٍ تأكيد استلام التغييرات.'); }
  if ((s.frozenBatchPending ?? 0) > 0 && s.pendingStuckMs >= STUCK_QUEUE_MS) {
    actions.push('recover-batch'); log.push('جارٍ استكمال إرسال دفعة متوقفة كما هي دون تكرار.');
  }
  if (s.pruneDue) { actions.push('prune-acked'); log.push('جارٍ تنظيف التغييرات المؤكد استلامها.'); }
  if (s.pending > 0 && s.pendingStuckMs >= STUCK_QUEUE_MS) {
    actions.push('run-exchange');
    log.push(`توجد ${s.pending} عملية معلقة؛ جارٍ إعادة المحاولة تلقائيًا (المحاولة ${attempt + 1}).`);
  }
  // Peer-pending alone never forces a 5s exchange while the listener is
  // live: the push applies it and the ack-outbox action above flushes the
  // ack. Forcing an exchange per tick was a self-sustaining quota burn.
  const peerPendingNeedsExchange = (s.peerPending ?? 0) > 0 && (!s.watchRunning || s.listenerHealthy === false || !s.sessionAlive);
  if ((peerPendingNeedsExchange || (s.waiting ?? 0) > 0 || (!s.sessionAlive && s.pending > 0)) && !actions.includes('run-exchange')) {
    actions.push('run-exchange'); log.push('توجد تغييرات من الجهاز الآخر؛ جارٍ استلامها الآن.');
  }
  if (s.reconcileNeeded && (s.pending > 0 || (s.peerPending ?? 0) > 0)) {
    if (!actions.includes('run-exchange')) actions.push('run-exchange');
    log.push('جارٍ إرسال تغييرات الجهاز الآخر قبل مطابقة البيانات.');
  } else if (s.reconcileNeeded && s.peerOnline === true && s.pending === 0) {
    actions.push('trigger-reconcile'); log.push('جارٍ مطابقة البيانات بين الجهازين.');
  }
  if (s.conflicts > 0) { actions.push('show-conflict'); log.push('يوجد تعديل متشابه يحتاج اختيارك.'); }
  if (s.duplicates > 0) { actions.push('show-duplicate'); log.push('توجد عملية مكررة تحتاج قرارك.'); }
  if (!actions.length) log.push(s.peerOnline === false ? 'الجهاز الآخر غير متصل؛ ستستكمل المزامنة عند فتحه.' : 'المزامنة تعمل بصورة طبيعية.');
  return { actions: actions.length ? actions : ['none'], log, healthy: actions.length === 0 };
}

/** Retry backoff for a stuck queue/session: 5s, 15s, 30s, then every minute. */
export function supervisorBackoffMs(attempt: number): number {
  return [5_000, 15_000, 30_000][attempt] ?? 60_000;
}

export interface SyncSupervisor { tick(): Promise<SupervisorVerdict>; stop(): void; attempts(): number }

/**
 * Always-running watchdog: ticks from launch regardless of page. `probe`
 * reads the live state, `heal` performs the verdict's actions. A failed heal
 * backs off instead of spinning; a healthy tick resets the attempt count.
 */
export function createSyncSupervisor(o: {
  intervalMs?: number;
  probe: () => Promise<SupervisorSnapshot>;
  heal: (actions: SupervisorAction[]) => Promise<void>;
  log?: (line: string) => void;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (h: unknown) => void;
}): SyncSupervisor {
  const interval = o.intervalMs ?? 15_000;
  const schedule = o.schedule ?? ((fn, ms) => setTimeout(fn, ms));
  const cancel = o.cancel ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let attempts = 0;
  let stopped = false;
  let inFlight: Promise<SupervisorVerdict> | null = null;
  let handle: unknown = null;
  const arm = (): void => {
    if (stopped) return;
    // Backoff is wired, not just defined: consecutive heal failures space
    // the next tick 5s -> 15s -> 30s -> 60s instead of hammering every 5s.
    const delay = attempts > 0 ? Math.max(interval, supervisorBackoffMs(attempts - 1)) : interval;
    handle = schedule(() => { void tick().catch(() => undefined); }, delay);
  };
  const tick = (): Promise<SupervisorVerdict> => {
    if (inFlight) return inFlight; // in-flight guard: ticks never stack
    inFlight = (async (): Promise<SupervisorVerdict> => {
      const verdict = supervise(await o.probe(), attempts);
      verdict.log.forEach((l) => o.log?.(l));
      const healing = verdict.actions.filter((a) => a !== 'none' && a !== 'show-conflict' && a !== 'show-duplicate');
      if (healing.length) {
        try { await o.heal(healing); attempts = 0; }
        catch { attempts += 1; }
      } else if (verdict.healthy) attempts = 0;
      return verdict;
    })().finally(() => { inFlight = null; arm(); });
    return inFlight;
  };
  arm();
  return {
    tick,
    stop(): void { stopped = true; if (handle !== null) cancel(handle); },
    attempts: () => attempts,
  };
}

/**
 * Event-driven Firebase use (owner direction): when connected and idle —
 * listener live, queue empty, verified, nothing pending a decision — there
 * is NO periodic heartbeat write and NO polling read. Firebase is touched
 * only when there is a change: a local commit publishes, the listener push
 * applies + acks, backup/reconcile run on change or day boundary. Presence
 * is the listener connection plus last activity/ack, never constant writes.
 */
export interface IdleGate { verified: boolean; listenerLive: boolean; pending: number; peerPending?: number; peerHasWork?: boolean; waiting?: number; conflicts: number; duplicates: number; reconcileNeeded: boolean; backupDue: boolean; pairingOrTransfer: boolean; ackOutboxPending?: boolean; frozenBatchPending?: number; flushDue?: boolean; visible?: boolean; paired?: boolean; bootstrapState?: string | null; peerKnown?: boolean; listenerDeadCatchupDue?: boolean }
export function shouldTouchFirebase(g: IdleGate): boolean {
  if (g.visible === false || g.paired === false) return false; // hidden / pre-pairing: zero calls
  if (g.peerHasWork === true) return true; // a bounded heartbeat read says the peer has unacked work; the heartbeat time alone never opens this gate
  if (g.pending > 0 || ((g.peerPending ?? 0) > 0 && !g.listenerLive) || (g.waiting ?? 0) > 0 || g.conflicts > 0 || g.duplicates > 0) return true;
  if (g.ackOutboxPending || (g.frozenBatchPending ?? 0) > 0 || g.flushDue) return true;
  if (g.reconcileNeeded || g.backupDue) return true;
  if (g.pairingOrTransfer) {
    // Active pairing/transfer polls; fenced/verify-failed/unpaired idle does not.
    if (g.bootstrapState === undefined) return true;
    return ['pairing', 'bootstrapping', 'verifying', 'verified'].includes(g.bootstrapState ?? ''); // verified+pairingOrTransfer = pairing code on screen
  }
  if (!g.verified) return g.bootstrapState === undefined;
  // Listener dead: one catch-up read to heal, then idle again — interval
  // gated by the caller (listenerDeadCatchupDue, 60s) so a dead listener
  // cannot force a drain query every 5s tick. No peer journal yet = no
  // listener to heal, so idle stays zero.
  return !g.listenerLive && g.peerKnown !== false && g.listenerDeadCatchupDue !== false;
}
