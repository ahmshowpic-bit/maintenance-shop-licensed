/**
 * The main process's handle on the sync engine that runs on its own thread (electron/sync-worker.ts).
 *
 * The rule this file exists for: the window never waits on sync. A nudge is a message, a screen's question is a message
 * with an answer and a timeout, and the status the card draws is answered from a cache when the worker is busy or stuck —
 * with the reason recorded, so the card can say «المزامنة متأخرة» instead of the program freezing.
 *
 * The second rule, learned from 0.5.230: a worker that cannot start must never leave the shop without sync. When the
 * thread fails to load, dies before it is ready, or keeps dying, the engine is built in this process instead — the same
 * factory (electron/syncEngine.ts), the same 250 ms publish/drain budgets, only the thread differs. The mode is logged,
 * and the card shows it only when it is the fallback.
 */
import { Worker } from 'node:worker_threads';
import { recordSyncDiag, syncDiagOn, type SyncDiagLine } from '../backend/src/core/sync/diagnostics';
import type { Db, DbCapabilities } from '../backend/src/core/database/connection';
import type { SyncService, SyncStatus } from '../backend/src/modules/sync/sync.service';
import { createSyncEngine, type SyncEngine } from './syncEngine';

/** Which host the engine is running in: its own thread (normal) or this process (fallback). */
export type SyncEngineMode = 'worker' | 'in-process';

export interface SyncHostOptions {
  workerFile: string;
  dbPath: string; key: Buffer;
  allowed: boolean;
  strictDrawer?: boolean;
  /**
   * The window's own connection, for the fallback only. The worker opens its own connection to the same file; this one
   * is already open, so a fallback engine builds on it exactly as the in-process engine did before 0.5.230.
   */
  local: { db: Db; capabilities: DbCapabilities };
  /** Called when the worker asks for a signed-in queue session: the Google grant is the main process's to read. */
  idToken: () => Promise<string | null>;
  /** The worker finished an exchange: any stale «re-link» flag on the Drive link can be cleared. */
  onExchangeSuccess?: () => void;
  log?: (level: string, message: string, extra?: Record<string, string | number>) => void;
  /** Which host the engine ended up in, and why, once — so the log says it and the card can say it if it is degraded. */
  onMode?: (mode: SyncEngineMode, reason?: string) => void;
  /** How long a screen's question may wait for the worker before it is answered with the cached value. */
  callTimeoutMs?: number;
  /** How long the worker may take to say it is ready before the engine is built here instead. */
  readyTimeoutMs?: number;
  /** Passed to the Worker (a test runs the TypeScript source through tsx; the program runs the built .cjs). */
  workerExecArgv?: string[];
}

export interface SyncHost {
  /** The object the container and the routes use. Every method answers from the worker. */
  service: SyncService;
  /** A write committed: tell the engine, do not wait for it. */
  nudge(): void;
  /** Push the licence gate and the Google grant state into the worker. */
  setAllowed(value: boolean): void;
  setGrant(g: { linked: boolean; needsReauth: boolean; needsReauthAt?: string | null; needsReauthEvidence?: string | null; tokenRenewedAt?: string | null }): void;
  setQueueSession(idToken: string | null): void;
  setDiagnosticsEnabled(value: boolean): void;
  /** The last status the worker produced (null until the first answer). */
  lastStatus(): SyncStatus | null;
  /** True when the worker has not answered for longer than the timeout: the card says so. */
  stalled(): boolean;
  /** 'worker' once it is up, 'in-process' when the fallback took over. */
  engineMode(): SyncEngineMode;
  dispose(): void;
}

export function createSyncHost(o: SyncHostOptions): SyncHost {
  const timeoutMs = o.callTimeoutMs ?? 8_000;
  const readyTimeoutMs = o.readyTimeoutMs ?? 20_000;
  const log = (level: string, message: string, extra?: Record<string, string | number>): void => { try { o.log?.(level, message, extra); } catch { /* logging never blocks sync */ } };
  let worker: Worker | null = null;
  let nextId = 1;
  let cache: SyncStatus | null = null;
  let lastAnswerAt = Date.now();
  let started = false;
  let autoRunning = false;
  /** Restarts after a worker that died on its own, so a transient failure is not a silent sync for the rest of the day. */
  let restarts = 0;
  /** The engine built here when the worker could not be. Null while the worker is the host. */
  let engine: SyncEngine | null = null;
  /** Why the worker lost the job: the log line and the card's reason. */
  let workerError = '';
  let readyTimer: NodeJS.Timeout | null = null;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  /** Initial API reads wait until either the worker is ready or the in-process fallback is established. */
  let initialHostSettled = false;
  const initialHostWaiters: Array<() => void> = [];
  const settleInitialHost = (): void => {
    if (initialHostSettled) return;
    initialHostSettled = true;
    for (const resolve of initialHostWaiters.splice(0)) resolve();
  };
  const waitForInitialHost = (): Promise<void> => {
    if (initialHostSettled) return Promise.resolve();
    return new Promise((resolve) => initialHostWaiters.push(resolve));
  };

  const post = (m: Record<string, unknown>): void => { try { worker?.postMessage(m); } catch { /* a dead worker is reported by lastStatus/stalled */ } };

  /**
   * The engine in this process, built from the same factory the worker uses. Called only when the thread has failed:
   * once it is up, every call, nudge and gate goes here instead of the dead thread.
   */
  const startInProcess = (reason: string): void => {
    if (engine) return;
    workerError = reason;
    try {
      engine = createSyncEngine({
        db: o.local.db, capabilities: o.local.capabilities,
        allowed: o.allowed, strictDrawer: o.strictDrawer,
        idToken: o.idToken, onExchangeSuccess: o.onExchangeSuccess,
      });
      log('WARN', 'sync engine: running in the main process instead of its own thread', { reason });
      try { o.onMode?.('in-process', reason); } catch { /* a listener is not worth an exception */ }
    } catch (e) {
      // The engine itself cannot be built here either: that is a real failure and the card must say it.
      log('ERROR', 'sync engine: could not start in the main process either', { error: String((e as Error)?.message ?? e) });
    }
    // The mode log is written before queued API reads are released, so the card and app.log agree about the host.
    settleInitialHost();
  };

  const call = <T>(method: string, args: unknown[]): Promise<T> => new Promise<T>((resolve, reject) => {
    if (!worker) { reject(new Error('sync worker is not running')); return; }
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      lastAnswerAt = Math.min(lastAnswerAt, Date.now() - timeoutMs);   // the worker is not answering: the card says so
      reject(new Error('sync worker did not answer'));
    }, timeoutMs);
    timer.unref?.();
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
    post({ type: 'call', id, method, args });
  });

  /** One door for every call: the engine in this process when it took over, the worker otherwise. */
  const invoke = async <T>(method: string, args: unknown[]): Promise<T> => {
    if (!engine && !initialHostSettled) await waitForInitialHost();
    if (!engine) return call<T>(method, args);
    const fn = (engine.service as unknown as Record<string, unknown>)[method];
    if (typeof fn !== 'function') return Promise.reject(new Error(`no method ${method}`));
    try { return await Promise.resolve((fn as (...a: unknown[]) => unknown).apply(engine.service, args) as T); } catch (e) { return Promise.reject(e as Error); }
  };

  const start = (): void => {
    if (worker || engine) return;
    try {
      worker = new Worker(o.workerFile, {
        workerData: { dbPath: o.dbPath, key: Array.from(o.key), allowed: o.allowed, diagEnabled: syncDiagOn(), ...(o.strictDrawer !== undefined ? { strictDrawer: o.strictDrawer } : {}) },
        ...(o.workerExecArgv ? { execArgv: o.workerExecArgv } : {}),
      });
    } catch (e) {
      workerError = String((e as Error)?.message ?? e);
      startInProcess(workerError || 'sync worker could not be constructed');
      return;
    }
    started = false;
    // A thread that loads but never says it is ready is as useless as one that cannot load, and it would keep the card
    // guessing forever: after this wait the engine runs here instead.
    readyTimer = setTimeout(() => {
      if (started || engine) return;
      log('ERROR', 'sync worker did not become ready; the engine will run in the main process', { waitedMs: readyTimeoutMs });
      const dead = worker; worker = null;
      try { void dead?.terminate(); } catch { /* it is already gone */ }
      startInProcess(`the worker did not become ready within ${Math.round(readyTimeoutMs / 1000)}s${workerError ? `: ${workerError}` : ''}`);
    }, readyTimeoutMs);
    readyTimer.unref?.();
    worker.on('message', (m: Record<string, unknown>) => {
      const type = String(m.type ?? '');
      if (type === 'diagnostic') {
        const line = m.line as SyncDiagLine | undefined;
        if (line && typeof line.gate === 'string' && typeof line.outcome === 'string') recordSyncDiag(line);
        return;
      }
      if (type === 'result') {
        const id = Number(m.id); const p = pending.get(id);
        if (!p) return;
        pending.delete(id); clearTimeout(p.timer);
        if (m.ok) { if (m.value && typeof m.value === 'object' && 'pending' in (m.value as object)) cache = m.value as SyncStatus; lastAnswerAt = Date.now(); p.resolve(m.value); }
        else p.reject(new Error(String(m.error ?? 'sync failed')));
        return;
      }
      if (type === 'ready') {
        started = true; restarts = 0; lastAnswerAt = Date.now();
        if (readyTimer) { clearTimeout(readyTimer); readyTimer = null; }
        log('INFO', 'sync worker ready');
        try { o.onMode?.('worker'); } catch { /* ignore */ }
        settleInitialHost();
        return;
      }
      if (type === 'need-session') { void o.idToken().then((t) => post({ type: 'session', idToken: t })).catch(() => post({ type: 'session', idToken: null })); return; }
      if (type === 'clear-reauth') { try { o.onExchangeSuccess?.(); } catch { /* ignore */ } return; }
      if (type === 'fatal') {
        workerError = String(m.error ?? 'sync worker failed to start');
        log('ERROR', 'sync worker failed to start', { error: workerError });
        // The worker stays alive after a failed build (its port keeps it up) and will never answer: hand the job over now.
        startInProcess(workerError);
        const dead = worker; worker = null;
        try { void dead?.terminate(); } catch { /* it is already gone */ }
        return;
      }
    });
    worker.on('error', (e) => {
      workerError = String((e as Error)?.message ?? '');
      log('ERROR', 'sync worker error', { detail: workerError });
    });
    worker.on('exit', (code) => {
      log(code === 0 ? 'INFO' : 'WARN', 'sync worker exited', { code });
      if (readyTimer) { clearTimeout(readyTimer); readyTimer = null; }
      const wasReady = started;
      worker = null; started = false;
      for (const [, p] of pending) { clearTimeout(p.timer); p.reject(new Error('sync worker exited')); }
      pending.clear();
      if (engine) return;                                  // the fallback already owns the engine
      if (!wasReady) { startInProcess(workerError || `the worker exited with code ${code} before it was ready`); return; }
      // A worker that dies on its own is retried a few times with a growing wait; after that the engine runs here, so a
      // repeated crash cannot leave the shop with no exchange at all.
      if (code !== 0 && restarts < 3) {
        restarts += 1;
        const wait = restarts * 5_000;
        log('WARN', 'sync worker will be restarted', { in: wait, attempt: restarts });
        const t = setTimeout(() => start(), wait); t.unref?.();
        return;
      }
      if (code !== 0) startInProcess(workerError || `the worker exited with code ${code} after ${restarts} restarts`);
    });
    log('INFO', 'sync worker starting');
  };

  /** The async methods are proxied: a screen's question travels, the answer comes back or times out. */
  const overrides: Record<string, unknown> = {
    nudge: () => { if (engine) { engine.service.nudge(); return; } post({ type: 'nudge' }); },
    startAutoRun: () => { autoRunning = true; if (engine) { engine.setAllowed(o.allowed); return; } post({ type: 'allowed', value: o.allowed }); start(); },
    stopAutoRun: () => { autoRunning = false; if (engine) engine.setAllowed(false); },
    autoRunning: () => autoRunning,
    setQueueSession: (client: unknown, idToken?: string | null) => { if (engine) { engine.setQueueSession(idToken ?? null); return; } if (idToken) o.idToken = async () => idToken; },
    noteSkipped: () => undefined,
    status: async () => {
      if (!engine && !initialHostSettled) await waitForInitialHost();
      // The fallback answers directly: same engine, same numbers, only slower because it shares this thread.
      if (engine) {
        const s = await engine.service.status();
        cache = s;
        return { ...s, workerStalled: false, engineMode: 'in-process' as const };
      }
      try { const s = await call<SyncStatus>('status', []); return { ...s, workerStalled: false, engineMode: 'worker' as const }; }
      // the card draws the last truth it has, marked as late, instead of waiting for a thread that is not answering
      catch (e) { if (cache) return { ...cache, workerStalled: true, engineMode: 'worker' as const }; throw e; }
    },
  };
  const service = new Proxy({}, {
    get: (_t, prop: string) => {
      if (prop in overrides) return overrides[prop];
      return (...args: unknown[]) => invoke(prop, args);
    },
  }) as unknown as SyncService;

  start();       // the engine runs from the moment the program opens, exactly as the in-process one did

  return {
    service,
    nudge: () => { if (engine) { engine.service.nudge(); return; } post({ type: 'nudge' }); },
    setAllowed: (value) => { if (engine) { engine.setAllowed(value); return; } post({ type: 'allowed', value }); },
    setGrant: (g) => { if (engine) { engine.setGrant(g); return; } post({ type: 'grant', ...g }); },
    setQueueSession: (idToken) => { if (engine) { engine.setQueueSession(idToken); return; } post({ type: 'session', idToken }); },
    setDiagnosticsEnabled: (value) => post({ type: 'diagnostics-enabled', value }),
    lastStatus: () => cache,
    stalled: () => !engine && started && Date.now() - lastAnswerAt > timeoutMs,
    engineMode: () => (engine ? 'in-process' : 'worker'),
    dispose: () => {
      settleInitialHost();
      if (readyTimer) { clearTimeout(readyTimer); readyTimer = null; }
      if (engine) { engine.stop(); engine = null; }
      post({ type: 'stop' });
      try { worker?.terminate(); } catch { /* leaving */ }
      worker = null;
    },
  };
}
