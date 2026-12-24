/**
 * The main process's handle on the sync engine that runs on its own thread (electron/sync-worker.ts).
 *
 * The rule this file exists for: the window never waits on sync. A nudge is a message, a screen's question is a message
 * with an answer and a timeout, and the status the card draws is answered from a cache when the worker is busy or stuck —
 * with the reason recorded, so the card can say «المزامنة متأخرة» instead of the program freezing.
 */
import { Worker } from 'node:worker_threads';
import type { SyncService, SyncStatus } from '../backend/src/modules/sync/sync.service';

export interface SyncHostOptions {
  workerFile: string;
  dbPath: string; key: Buffer;
  allowed: boolean;
  strictDrawer?: boolean;
  /** Called when the worker asks for a signed-in queue session: the Google grant is the main process's to read. */
  idToken: () => Promise<string | null>;
  /** The worker finished an exchange: any stale «re-link» flag on the Drive link can be cleared. */
  onExchangeSuccess?: () => void;
  log?: (level: string, message: string, extra?: Record<string, string | number>) => void;
  /** How long a screen's question may wait for the worker before it is answered with the cached value. */
  callTimeoutMs?: number;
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
  /** The last status the worker produced (null until the first answer). */
  lastStatus(): SyncStatus | null;
  /** True when the worker has not answered for longer than the timeout: the card says so. */
  stalled(): boolean;
  dispose(): void;
}

export function createSyncHost(o: SyncHostOptions): SyncHost {
  const timeoutMs = o.callTimeoutMs ?? 8_000;
  const log = (level: string, message: string, extra?: Record<string, string | number>): void => { try { o.log?.(level, message, extra); } catch { /* logging never blocks sync */ } };
  let worker: Worker | null = null;
  let nextId = 1;
  let cache: SyncStatus | null = null;
  let lastAnswerAt = Date.now();
  let started = false;
  let autoRunning = false;
  /** Restarts after a worker that died on its own, so a transient failure is not a silent sync for the rest of the day. */
  let restarts = 0;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

  const post = (m: Record<string, unknown>): void => { try { worker?.postMessage(m); } catch { /* a dead worker is reported by lastStatus/stalled */ } };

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

  const start = (): void => {
    if (worker) return;
    worker = new Worker(o.workerFile, {
      workerData: { dbPath: o.dbPath, key: Array.from(o.key), allowed: o.allowed, ...(o.strictDrawer !== undefined ? { strictDrawer: o.strictDrawer } : {}) },
      ...(o.workerExecArgv ? { execArgv: o.workerExecArgv } : {}),
    });
    worker.on('message', (m: Record<string, unknown>) => {
      const type = String(m.type ?? '');
      if (type === 'result') {
        const id = Number(m.id); const p = pending.get(id);
        if (!p) return;
        pending.delete(id); clearTimeout(p.timer);
        if (m.ok) { if (m.value && typeof m.value === 'object' && 'pending' in (m.value as object)) cache = m.value as SyncStatus; lastAnswerAt = Date.now(); p.resolve(m.value); }
        else p.reject(new Error(String(m.error ?? 'sync failed')));
        return;
      }
      if (type === 'ready') { started = true; restarts = 0; lastAnswerAt = Date.now(); log('INFO', 'sync worker ready'); return; }
      if (type === 'need-session') { void o.idToken().then((t) => post({ type: 'session', idToken: t })).catch(() => post({ type: 'session', idToken: null })); return; }
      if (type === 'clear-reauth') { try { o.onExchangeSuccess?.(); } catch { /* ignore */ } return; }
      if (type === 'fatal') { log('ERROR', 'sync worker failed to start', { error: String(m.error ?? '') }); return; }
    });
    worker.on('error', (e) => { log('ERROR', 'sync worker error', { detail: String((e as Error)?.message ?? '') }); });
    worker.on('exit', (code) => {
      log(code === 0 ? 'INFO' : 'WARN', 'sync worker exited', { code });
      worker = null; started = false;
      for (const [, p] of pending) { clearTimeout(p.timer); p.reject(new Error('sync worker exited')); }
      pending.clear();
      // A worker that dies on its own is retried a few times with a growing wait; after that the failure stands and the
      // card says it (status has no answer to give). Never a silent sync, never a spin.
      if (code !== 0 && restarts < 3) {
        restarts += 1;
        const wait = restarts * 5_000;
        log('WARN', 'sync worker will be restarted', { in: wait, attempt: restarts });
        const t = setTimeout(() => start(), wait); t.unref?.();
      }
    });
    log('INFO', 'sync worker starting');
  };

  /** The async methods are proxied: a screen's question travels, the answer comes back or times out. */
  const overrides: Record<string, unknown> = {
    nudge: () => { post({ type: 'nudge' }); },
    startAutoRun: () => { autoRunning = true; post({ type: 'allowed', value: o.allowed }); start(); },
    stopAutoRun: () => { autoRunning = false; },
    autoRunning: () => autoRunning,
    setQueueSession: (client: unknown, idToken?: string | null) => { if (idToken) o.idToken = async () => idToken; },
    noteSkipped: () => undefined,
    status: async () => {
      try { const s = await call<SyncStatus>('status', []); return { ...s, workerStalled: false }; }
      // the card draws the last truth it has, marked as late, instead of waiting for a thread that is not answering
      catch (e) { if (cache) return { ...cache, workerStalled: true }; throw e; }
    },
  };
  const service = new Proxy({}, {
    get: (_t, prop: string) => {
      if (prop in overrides) return overrides[prop];
      return (...args: unknown[]) => call(prop, args);
    },
  }) as unknown as SyncService;

  start();       // the engine runs from the moment the program opens, exactly as the in-process one did

  return {
    service,
    nudge: () => { post({ type: 'nudge' }); },
    setAllowed: (value) => { post({ type: 'allowed', value }); },
    setGrant: (g) => { post({ type: 'grant', ...g }); },
    setQueueSession: (idToken) => { post({ type: 'session', idToken }); },
    lastStatus: () => cache,
    stalled: () => started && Date.now() - lastAnswerAt > timeoutMs,
    dispose: () => { post({ type: 'stop' }); try { worker?.terminate(); } catch { /* leaving */ } worker = null; },
  };
}
