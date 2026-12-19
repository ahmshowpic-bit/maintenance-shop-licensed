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
}
export type SupervisorAction =
  | 'start-watch' | 'restore-session' | 'run-exchange' | 'trigger-reconcile'
  | 'show-conflict' | 'show-duplicate' | 'flush-queue' | 'flush-ack' | 'recover-batch' | 'prune-acked' | 'none';
export interface SupervisorVerdict { actions: SupervisorAction[]; log: string[]; healthy: boolean }

export const STUCK_QUEUE_MS = 60_000;

export function supervise(s: SupervisorSnapshot, attempt = 0): SupervisorVerdict {
  const actions: SupervisorAction[] = [];
  const log: string[] = [];
  if (s.explicitlyDisconnected) {
    return { actions: ['none'], log: ['المزامنة متوقفة بطلب المستخدم.'], healthy: true };
  }
  if (!s.sessionAlive) { actions.push('restore-session'); log.push('جارٍ استعادة جلسة الحساب تلقائيًا.'); }
  if (!s.watchRunning || s.listenerHealthy === false) { actions.push('start-watch'); log.push('جارٍ إعادة تشغيل مراقبة المزامنة.'); }
  if (s.listenerHealthy === false && !actions.includes('run-exchange')) { actions.push('run-exchange'); log.push('جارٍ استلام تغييرات الجهاز الآخر الآن.'); }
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
  if (((s.peerPending ?? 0) > 0 || (s.waiting ?? 0) > 0 || (!s.sessionAlive && s.pending > 0)) && !actions.includes('run-exchange')) {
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
  const schedule = o.schedule ?? ((fn, ms) => setInterval(fn, ms));
  const cancel = o.cancel ?? ((h) => clearInterval(h as ReturnType<typeof setInterval>));
  let attempts = 0;
  let stopped = false;
  const tick = async (): Promise<SupervisorVerdict> => {
    const verdict = supervise(await o.probe(), attempts);
    verdict.log.forEach((l) => o.log?.(l));
    const healing = verdict.actions.filter((a) => a !== 'none' && a !== 'show-conflict' && a !== 'show-duplicate');
    if (healing.length) {
      try { await o.heal(healing); attempts = 0; }
      catch { attempts += 1; }
    } else if (verdict.healthy) attempts = 0;
    return verdict;
  };
  const handle = schedule(() => { if (!stopped) void tick().catch(() => undefined); }, interval);
  return {
    tick,
    stop(): void { stopped = true; cancel(handle); },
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
export interface IdleGate { verified: boolean; listenerLive: boolean; pending: number; peerPending?: number; waiting?: number; conflicts: number; duplicates: number; reconcileNeeded: boolean; backupDue: boolean; pairingOrTransfer: boolean; ackOutboxPending?: boolean; frozenBatchPending?: number; flushDue?: boolean }
export function shouldTouchFirebase(g: IdleGate): boolean {
  if (g.pairingOrTransfer || !g.verified) return true;
  if (g.pending > 0 || (g.peerPending ?? 0) > 0 || (g.waiting ?? 0) > 0 || g.conflicts > 0 || g.duplicates > 0) return true;
  if (g.ackOutboxPending || (g.frozenBatchPending ?? 0) > 0 || g.flushDue) return true;
  if (g.reconcileNeeded || g.backupDue) return true;
  return !g.listenerLive; // listener dead: one catch-up read to heal, then idle again
}
