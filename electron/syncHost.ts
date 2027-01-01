/**
 * The main process's handle on the sync engine, which never runs on the window's thread.
 *
 * The rule this file exists for: the window never waits on sync, and the thread that answers the window's screens never
 * runs the exchange. A nudge is a message, a screen's question is a message with an answer and a timeout, and the status
 * the card draws is answered from a cache when the engine is busy or stuck — with the reason recorded, so the card can
 * say «المزامنة متأخرة» instead of the program freezing.
 *
 * The host ladder, in order:
 *   1. a worker thread (electron/sync-worker.ts) — the normal case, cheapest to start;
 *   2. a separate process (electron/sync-child.ts) — same engine, same protocol, used when the thread cannot start;
 *   3. off for this session, said in the log and on the card.
 *
 * Step 2 replaced an in-process engine. That fallback (learned in 0.5.230, when a broken worker left the shop with no
 * exchange at all) kept sync alive but ran it on the thread that serves the API: while the exchange read and hashed the
 * shop's tables, every request from the window went unanswered until the client gave up and told the owner the program
 * could not reach its own service. A process keeps 0.5.230's promise without that cost. And step 3 is not data loss: the
 * journal holds every change and the next launch sends it.
 */
import { fork, type ChildProcess } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { recordSyncDiag, syncDiagOn, type SyncDiagLine } from '../backend/src/core/sync/diagnostics';
import { callExceededGrace, restartAllowed } from '../backend/src/core/sync/wedge';
import type { SyncService, SyncStatus } from '../backend/src/modules/sync/sync.service';

/** Which host runs the engine: its own thread, its own process, or nothing this session. */
export type SyncEngineMode = 'worker' | 'child' | 'off';

export interface SyncHostOptions {
  workerFile: string;
  /** The same host as its own process. A build that does not ship it goes straight from the thread to off. */
  childFile?: string;
  dbPath: string; key: Buffer;
  allowed: boolean;
  strictDrawer?: boolean;
  /** Called when the engine asks for a signed-in queue session: the Google grant is the main process's to read. */
  idToken: () => Promise<string | null>;
  /** The engine finished an exchange: any stale «re-link» flag on the Drive link can be cleared. */
  onExchangeSuccess?: () => void;
  log?: (level: string, message: string, extra?: Record<string, string | number>) => void;
  /** Which host the engine ended up in, and why, once — so the log says it and the card can say it if it is degraded. */
  onMode?: (mode: SyncEngineMode, reason?: string) => void;
  /** How long a screen's question may wait for the engine before it is answered with the cached value. */
  callTimeoutMs?: number;
  /**
   * How long a RUN may wait. A run is not a screen's question: it stages the journal, publishes and drains, and on the
   * owner's own machine the first one after a start took longer than the eight seconds a screen gets. Refusing it at
   * eight seconds wrote «busy» into the log and threw the result away — the run carried on in the engine and the line
   * that would have said «sent 3, pending 0» belonged to the call that had already been rejected. Nothing else gets this
   * window: every other call still answers from the cached truth in eight seconds.
   */
  runTimeoutMs?: number;
  /** How long a host may take to say it is ready before the next host in the ladder is tried. */
  readyTimeoutMs?: number;
  /**
   * How long the engine may go without answering before it is replaced. Two unanswered calls say «busy»; this long
   * without a single answer says stopped, and the engine that holds the loop and its locks is restarted.
   */
  wedgeGraceMs?: number;
  /** How many times a session may restart a stopped engine before it leaves it to the crash ladder. */
  wedgeRestartCap?: number;
  /** Passed to the thread (a test runs the TypeScript source through tsx; the program runs the built .cjs). */
  workerExecArgv?: string[];
  /** Passed to the process host, for the same reason. */
  childExecArgv?: string[];
}

export interface SyncHost {
  /** The object the container and the routes use. Every method answers from the host. */
  service: SyncService;
  /** A write committed: tell the engine, do not wait for it. */
  nudge(): void;
  /** Push the licence gate and the Google grant state into the engine. */
  setAllowed(value: boolean): void;
  setGrant(g: { linked: boolean; needsReauth: boolean; needsReauthAt?: string | null; needsReauthEvidence?: string | null; tokenRenewedAt?: string | null }): void;
  setQueueSession(idToken: string | null): void;
  setDiagnosticsEnabled(value: boolean): void;
  /** The last status the engine produced (null until the first answer). */
  lastStatus(): SyncStatus | null;
  /** True when the engine has not answered for longer than the timeout: the card says so. */
  stalled(): boolean;
  /** 'worker' once it is up, 'child' when the process host took over, 'off' when neither could start. */
  engineMode(): SyncEngineMode;
  dispose(): void;
}

export function createSyncHost(o: SyncHostOptions): SyncHost {
  const timeoutMs = o.callTimeoutMs ?? 8_000;
  const runTimeoutMs = o.runTimeoutMs ?? 180_000;
  const readyTimeoutMs = o.readyTimeoutMs ?? 20_000;
  const wedgeGraceMs = o.wedgeGraceMs ?? 60_000;
  const wedgeRestartCap = o.wedgeRestartCap ?? 8;
  const log = (level: string, message: string, extra?: Record<string, string | number>): void => { try { o.log?.(level, message, extra); } catch { /* logging never blocks sync */ } };
  let thread: Worker | null = null;
  let child: ChildProcess | null = null;
  let nextId = 1;
  let cache: SyncStatus | null = null;
  let started = false;
  let autoRunning = false;
  /** Restarts after a host that died on its own, so a transient failure is not a silent sync for the rest of the day. */
  let restarts = 0;
  /** Why the current host lost the job: the log line and the card's reason. */
  let hostError = '';
  let readyTimer: NodeJS.Timeout | null = null;
  /** The ladder is spent: nothing is running, and the card must say so instead of showing a stale truth as current. */
  let gaveUp = false;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  /** Initial API reads wait until a host is ready or the ladder is spent. */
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

  const post = (m: Record<string, unknown>): void => {
    try {
      if (thread) thread.postMessage(m);
      else if (child?.connected) child.send(m);
    } catch { /* a dead host is reported by lastStatus/stalled */ }
  };

  // One slow answer is not a dead engine. The first call after "ready" lands while the engine is still reading the
  // journal and opening its database, and on 30 Dec a single 8s miss at 16:34:30 told the card the engine was not
  // answering while it was in fact working (the changes it had queued were sent by the next launch, and no error
  // followed). Two misses in a row is a host that has stopped answering; one is a host that is busy.
  let missedAnswers = 0;
  /**
   * When the engine last stopped answering. Two misses say «busy»; a full grace with no answer at all says stopped.
   *
   * Why this exists: on 31 Dec the engine wedged three times (12:15, 16:58, 16:59) and then for good at 18:11, and the
   * only cure was closing the program from the tray. A run that never settles owns the service's single `running`
   * promise and the global operation chain, so every later tick joined the dead run and wrote nothing at all. This is
   * the release: the process that holds them is replaced, and the log names the call it died on.
   */
  let unansweringSince: number | null = null;
  let lastCallMethod = '';
  /**
   * When the engine last said anything at all. The wedge grace is measured from this, not from a call timing out: with a
   * run allowed 180 seconds, a call that times out can no longer be the clock that notices a dead engine, and the
   * protection we built on 31 Dec would have drifted out to minutes. Silence is the signal; a working engine that keeps
   * talking is never restarted for being slow.
   */
  let lastHeardAt = Date.now();
  let wedgeRestarts = 0;
  const restartWedged = (): void => {
    if (gaveUp) return;
    const forMs = unansweringSince === null ? 0 : Date.now() - unansweringSince;
    const host = thread ? 'worker' : child ? 'child' : 'none';
    wedgeRestarts += 1;
    unansweringSince = null;
    missedAnswers = 0;
    log('WARN', 'sync engine stopped answering; restarting it', {
      forMs, method: lastCallMethod, host, attempt: wedgeRestarts,
      card: 'المزامنة كانت واقفة وأعادت تشغيل نفسها',
    });
    recordSyncDiag({ gate: 'timeout', outcome: 'blocked', ms: forMs, error: `no answer to ${lastCallMethod || 'the engine'}`, detail: 'restarted' });
    rejectPending('the sync engine was restarted');
    if (thread) { dropThread(); startThread(); }
    else if (child) { dropChild(); startChild('the engine stopped answering'); }
    else startThread();
  };
  const call = <T>(method: string, args: unknown[]): Promise<T> => new Promise<T>((resolve, reject) => {
    if (!thread && !child) { reject(new Error('the sync engine is not running')); return; }
    lastCallMethod = method;
    const id = nextId++;
    const budget = method === 'run' ? runTimeoutMs : timeoutMs;
    const timer = setTimeout(() => {
      pending.delete(id);
      missedAnswers += 1;
      if (unansweringSince === null) unansweringSince = Date.now();
      const silentFor = Date.now() - unansweringSince;
      if (silentFor >= wedgeGraceMs && wedgeRestarts < wedgeRestartCap) { reject(new Error('the sync engine was restarted')); restartWedged(); return; }
      reject(new Error(missedAnswers >= 2 ? 'the sync engine did not answer' : 'the sync engine is busy'));
    }, budget);
    timer.unref?.();
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
    // The grace, on its own clock: a call still outstanding after the grace, with the engine saying nothing at all in
    // that time, is a wedge — whatever budget that call was given. A slow run that keeps talking reschedules the check
    // instead of being killed for being slow.
    const startedAt = Date.now();
    const graceCheck = (): void => {
      if (!pending.has(id)) return;                                   // answered: nothing to do
      // The clock is this call's own, not the engine's last word anywhere. On 1 Jan the engine kept talking while one
      // call never settled, so the silence clock never ran out and the wedge was never replaced: the screens waited
      // for ten minutes and the export route behind them returned nothing at all.
      const now = Date.now();
      if (!callExceededGrace(startedAt, now, wedgeGraceMs)) {
        const t = setTimeout(graceCheck, Math.max(20, wedgeGraceMs - (now - startedAt))); t.unref?.();
        return;
      }
      if (!restartAllowed(wedgeRestarts, wedgeRestartCap)) {
        if (wedgeRestarts === wedgeRestartCap) {
          wedgeRestarts += 1;
          log('ERROR', 'sync engine stopped answering; no restarts left this session', { method: lastCallMethod, cap: wedgeRestartCap, card: 'المزامنة واقفة، اقفل البرنامج وافتحه' });
        }
        return;
      }
      pending.delete(id);
      reject(new Error('the sync engine was restarted'));
      restartWedged();
    };
    const graceTimer = setTimeout(graceCheck, wedgeGraceMs);
    graceTimer.unref?.();
    const settle = pending.get(id)!;
    const innerResolve = settle.resolve, innerReject = settle.reject;
    settle.resolve = (v: unknown): void => { clearTimeout(graceTimer); innerResolve(v); };
    settle.reject = (e: Error): void => { clearTimeout(graceTimer); innerReject(e); };
    post({ type: 'call', id, method, args });
  });

  const rejectPending = (why: string): void => {
    for (const [, p] of pending) { clearTimeout(p.timer); p.reject(new Error(why)); }
    pending.clear();
  };

  const clearReadyTimer = (): void => { if (readyTimer) { clearTimeout(readyTimer); readyTimer = null; } };

  /** One message loop for both kinds of host: the protocol is the same because the engine is the same. */
  const handleMessage = (m: Record<string, unknown>): void => {
    lastHeardAt = Date.now();
    const type = String(m.type ?? '');
    if (type === 'log') {
      // A line the engine asked for: written here because this process owns the log file.
      const level = String(m.level ?? 'INFO') === 'WARN' ? 'WARN' : String(m.level ?? 'INFO') === 'ERROR' ? 'ERROR' : 'INFO';
      log(level, String(m.text ?? ''));
      return;
    }
    if (type === 'diagnostic') {
      const line = m.line as SyncDiagLine | undefined;
      if (line && typeof line.gate === 'string' && typeof line.outcome === 'string') recordSyncDiag(line);
      return;
    }
    if (type === 'result') {
      const id = Number(m.id); const p = pending.get(id);
      if (!p) return;
      pending.delete(id); clearTimeout(p.timer);
      if (m.ok) { if (m.value && typeof m.value === 'object' && 'pending' in (m.value as object)) cache = m.value as SyncStatus; missedAnswers = 0; unansweringSince = null; p.resolve(m.value); }
      else p.reject(new Error(String(m.error ?? 'sync failed')));
      return;
    }
    if (type === 'ready') {
      started = true; restarts = 0; missedAnswers = 0; unansweringSince = null;
      clearReadyTimer();
      log('INFO', `sync host ready (${mode()})`);
      try { o.onMode?.(mode()); } catch { /* ignore */ }
      settleInitialHost();
      return;
    }
    if (type === 'need-session') { void o.idToken().then((t) => post({ type: 'session', idToken: t })).catch(() => post({ type: 'session', idToken: null })); return; }
    if (type === 'clear-reauth') { try { o.onExchangeSuccess?.(); } catch { /* ignore */ } return; }
    if (type === 'fatal') {
      hostError = String(m.error ?? 'the sync host failed to start');
      log('ERROR', `sync ${mode()} failed to start`, { error: hostError });
      // A host that built nothing will never answer: climb the ladder now rather than waiting for its timeout.
      if (thread) { dropThread(); startChild(hostError); } else { dropChild(); giveUp(hostError); }
      return;
    }
  };

  const mode = (): SyncEngineMode => (thread ? 'worker' : child ? 'child' : 'off');

  const dropThread = (): void => {
    const dead = thread; thread = null; started = false;
    try { void dead?.terminate(); } catch { /* it is already gone */ }
  };
  const dropChild = (): void => {
    const dead = child; child = null; started = false;
    try { dead?.kill(); } catch { /* it is already gone */ }
  };

  /** The last rung: nothing runs, and the session says so. The journal keeps the changes for the next launch. */
  const giveUp = (reason: string): void => {
    if (gaveUp) return;
    gaveUp = true;
    hostError = reason;
    clearReadyTimer();
    rejectPending('the sync engine could not start');
    log('ERROR', 'sync is off for this session: no host could start, so nothing is exchanging; every change stays in the journal on this device and goes out on the next launch', { reason, card: 'المزامنة متوقفة في هذه الجلسة' });
    try { o.onMode?.('off', reason); } catch { /* ignore */ }
    settleInitialHost();
  };

  /** Rung 2: the engine in its own process. Same protocol, same engine, no shared thread with the API. */
  const startChild = (reason: string): void => {
    if (child || gaveUp) return;
    if (!o.childFile) { giveUp(reason || 'the worker thread could not start and this build has no process host'); return; }
    hostError = reason;
    try {
      child = fork(o.childFile, [], {
        env: {
          ...process.env,
          // In a packaged Electron app `fork` runs process.execPath, which is the APP, not node: without this the child
          // starts a second copy of FixManager — same single-instance lock, same database, its own migrations — and
          // the owner gets an app that cannot answer its own screens. ELECTRON_RUN_AS_NODE makes it the plain Node
          // process this host is meant to be.
          ELECTRON_RUN_AS_NODE: '1',
          FM_SYNC_START: JSON.stringify({ dbPath: o.dbPath, key: Array.from(o.key), allowed: o.allowed, strictDrawer: o.strictDrawer, diagEnabled: syncDiagOn() }),
        },
        execArgv: o.childExecArgv ?? [],
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
    } catch (e) {
      child = null;
      giveUp(`${reason ? `${reason}; ` : ''}the process host could not be started: ${String((e as Error)?.message ?? e)}`);
      return;
    }
    started = false;
    child.on('message', (m) => handleMessage(m as Record<string, unknown>));
    child.on('error', (e) => { hostError = String((e as Error)?.message ?? ''); log('ERROR', 'sync process host error', { detail: hostError }); });
    child.on('exit', (code) => {
      log(code === 0 ? 'WARN' : 'ERROR', 'sync process host exited', {
        code: code ?? -1, wasReady: started ? 'yes' : 'no', restarts, next: started && code !== 0 && restarts < 3 ? `restart in ${(restarts + 1) * 5_000}ms` : 'sync will be off for this session',
      });
      clearReadyTimer();
      const wasReady = started;
      child = null; started = false;
      rejectPending('the sync process host exited');
      if (gaveUp) return;
      if (!wasReady) { giveUp(hostError || `the process host exited with code ${code} before it was ready`); return; }
      if (code !== 0 && restarts < 3) {
        restarts += 1;
        const wait = restarts * 5_000;
        log('WARN', 'sync process host will be restarted', { in: wait, attempt: restarts });
        const t = setTimeout(() => startChild(hostError), wait); t.unref?.();
        return;
      }
      if (code !== 0) giveUp(hostError || `the process host exited with code ${code} after ${restarts} restarts`);
    });
    readyTimer = setTimeout(() => {
      if (started) return;
      log('ERROR', 'sync process host did not become ready', { waitedMs: readyTimeoutMs });
      dropChild();
      giveUp(`the process host did not become ready within ${Math.round(readyTimeoutMs / 1000)}s${hostError ? `: ${hostError}` : ''}`);
    }, readyTimeoutMs);
    readyTimer.unref?.();
    log('INFO', 'sync process host starting', reason ? { reason } : undefined);
  };

  /** Rung 1: the engine on its own thread. */
  const startThread = (): void => {
    if (thread || child || gaveUp) return;
    try {
      thread = new Worker(o.workerFile, {
        workerData: { dbPath: o.dbPath, key: Array.from(o.key), allowed: o.allowed, diagEnabled: syncDiagOn(), ...(o.strictDrawer !== undefined ? { strictDrawer: o.strictDrawer } : {}) },
        ...(o.workerExecArgv ? { execArgv: o.workerExecArgv } : {}),
      });
    } catch (e) {
      thread = null;
      hostError = String((e as Error)?.message ?? e);
      startChild(hostError || 'the worker thread could not be constructed');
      return;
    }
    started = false;
    // A thread that loads but never says it is ready is as useless as one that cannot load: after this wait the next
    // rung is tried, and the API thread is never asked to do the engine's work.
    readyTimer = setTimeout(() => {
      if (started) return;
      log('ERROR', 'sync worker did not become ready; trying its own process instead', { waitedMs: readyTimeoutMs });
      dropThread();
      startChild(`the worker did not become ready within ${Math.round(readyTimeoutMs / 1000)}s${hostError ? `: ${hostError}` : ''}`);
    }, readyTimeoutMs);
    readyTimer.unref?.();
    thread.on('message', (m) => handleMessage(m as Record<string, unknown>));
    thread.on('error', (e) => { hostError = String((e as Error)?.message ?? ''); log('ERROR', 'sync worker error', { detail: hostError }); });
    thread.on('exit', (code) => {
      // One line that answers the question the owner's log has to answer by itself: did it leave before or after it was
      // ready, and what does the program do about it next.
      log(code === 0 ? 'WARN' : 'ERROR', 'sync worker exited', {
        code: code ?? -1, wasReady: started ? 'yes' : 'no', restarts, next: started && code !== 0 && restarts < 3 ? `restart in ${(restarts + 1) * 5_000}ms` : 'the process host will be tried',
      });
      clearReadyTimer();
      const wasReady = started;
      thread = null; started = false;
      rejectPending('sync worker exited');
      if (gaveUp) return;
      if (!wasReady) { startChild(hostError || `the worker exited with code ${code} before it was ready`); return; }
      // A worker that dies on its own is retried a few times with a growing wait, then the next rung takes over.
      if (code !== 0 && restarts < 3) {
        restarts += 1;
        const wait = restarts * 5_000;
        log('WARN', 'sync worker will be restarted', { in: wait, attempt: restarts });
        const t = setTimeout(() => startThread(), wait); t.unref?.();
        return;
      }
      if (code !== 0) startChild(hostError || `the worker exited with code ${code} after ${restarts} restarts`);
    });
    log('INFO', 'sync worker starting');
  };

  /** The async methods are proxied: a screen's question travels, the answer comes back or times out. */
  const overrides: Record<string, unknown> = {
    nudge: () => { post({ type: 'nudge' }); },
    startAutoRun: () => { autoRunning = true; post({ type: 'allowed', value: o.allowed }); startThread(); },
    stopAutoRun: () => { autoRunning = false; post({ type: 'allowed', value: false }); },
    autoRunning: () => autoRunning,
    setQueueSession: (client: unknown, idToken?: string | null) => { if (idToken) o.idToken = async () => idToken; },
    noteSkipped: () => undefined,
    status: async () => {
      if (!initialHostSettled) await waitForInitialHost();
      // The card draws the last truth it has, marked as late, instead of waiting for an engine that is not answering.
      if (gaveUp) {
        if (cache) return { ...cache, workerStalled: true, engineMode: 'off' as const };
        // Nothing has ever answered in this session. The card needs a shape it can draw, and every number in it is
        // explicitly unknown rather than zero: engineMode 'off' is what it shows, with the reason.
        return {
          pending: 0, conflicts: 0, notices: 0, dropped: 0, review: 0,
          bootstrap: { state: 'unknown', detail: null, generation: null, progress: null } as unknown as SyncStatus['bootstrap'],
          listener: null, listenerWhy: null, listenerError: null, last: null, reconcileUnresolved: [],
          problem: { at: new Date().toISOString(), kind: 'error', message: 'المزامنة متوقفة في هذه الجلسة؛ كل تعديل محفوظ على هذا الجهاز وسيُرسل عند إعادة تشغيل البرنامج.', detail: hostError || null },
          workerStalled: true, engineMode: 'off' as const,
          signedIn: false, sessionActionNeeded: false, grantLinked: false, needsReauth: false,
          needsReauthAt: null, needsReauthEvidence: null, tokenRenewedAt: null,
          attempting: false, lastAttemptAt: null,
          truth: { device: null, peer: null, agree: null, sections: [], at: null } as unknown as SyncStatus['truth'],
        };
      }
      try { const s = await call<SyncStatus>('status', []); return { ...s, workerStalled: false, engineMode: mode() }; }
      catch (e) { if (cache) return { ...cache, workerStalled: true, engineMode: mode() }; throw e; }
    },
    // A screen asking for a list while the engine is off gets an empty list and the reason on the card — never an error
    // that reads to the owner as «the program is broken».
    conflicts: async () => { if (gaveUp && !thread && !child) return []; return await call('conflicts', []); },
    review: async () => { if (gaveUp && !thread && !child) return []; return await call('review', []); },
  };
  const service = new Proxy({}, {
    get: (_t, prop: string) => {
      if (prop in overrides) return overrides[prop];
      return (...args: unknown[]) => call(prop, args);
    },
  }) as unknown as SyncService;

  startThread();       // the engine runs from the moment the program opens, exactly as it always has

  return {
    service,
    nudge: () => post({ type: 'nudge' }),
    setAllowed: (value) => post({ type: 'allowed', value }),
    setGrant: (g) => post({ type: 'grant', ...g }),
    setQueueSession: (idToken) => post({ type: 'session', idToken }),
    setDiagnosticsEnabled: (value) => post({ type: 'diagnostics-enabled', value }),
    lastStatus: () => cache,
    // Two unanswered calls in a row, not «no answer for a while»: the engine reads the whole journal on its first run
    // and a busy engine is not a broken one. The card says «متأخرة قليلًا» only after the host has really stopped.
    stalled: () => !gaveUp && started && missedAnswers >= 2,
    engineMode: () => mode(),
    dispose: () => {
      settleInitialHost();
      clearReadyTimer();
      gaveUp = true;
      rejectPending('the program is closing');
      post({ type: 'stop' });
      dropThread();
      dropChild();
    },
  };
}
