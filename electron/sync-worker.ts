/**
 * The sync engine, on its own thread.
 *
 * Why: the exchange runs inside the process that owns the window, and everything it does — the Firestore client, the
 * merge of an arrival batch, the duplicate scan, the deferred drain — happens on the thread that pumps the window's
 * messages. A network that is present but slow, or a big arrival batch, is therefore felt by the owner as a frozen
 * program («اي عمليه بعملها وانت فاتح نت علي الكومبيوتر بيعلق»). His design, in his words: «خلي البرنامج يشتغل اوف
 * لاين واول ما العمليه تتحفظ يبعت للمزامنه في الخلفية عشان البرنامج متجمدش» — the program works offline, the saved
 * operation goes to sync in the background, and the program does not freeze.
 *
 * So the engine lives here, with its OWN connection to the same database (SQLCipher + WAL allow a second connection in
 * another thread; the window's connection keeps serving screens and writes). The main process sends a nudge when a write
 * commits and never waits for this thread; if this thread is stuck on the network, the program is unaffected and the
 * failure is recorded where the card can show it.
 *
 * This file is a thin host: the engine itself is built by electron/syncEngine.ts, the same factory the main process uses
 * when it has to run the engine itself because this thread could not start (electron/syncHost.ts).
 *
 * What crosses the boundary, and nothing else:
 *  - licence gate (allowed) and the Google session, both pushed by the main process;
 *  - a nudge after a committed write (fire and forget);
 *  - method calls for the screens (pairing, review, compare, conflicts, …), answered by id;
 *  - the status the card draws, answered by id with a cache in the main process.
 * The payments a remote change needs are written here, through a container built on this thread's connection: no write
 * ever crosses back into the window's thread inside a transaction.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { configureSyncDiag, setSyncDiagEnabled, type SyncDiagLine } from '../backend/src/core/sync/diagnostics';
import { openDatabase, type AppDatabase } from '../backend/src/core/database/connection';
import { createSyncEngine, type SyncEngine } from './syncEngine';

export interface SyncWorkerStart {
  dbPath: string; key: number[];
  /** License feature gate as the main process sees it at start; updated by messages afterwards. */
  allowed: boolean;
  strictDrawer?: boolean;
  diagEnabled?: boolean;
}
type FromMain =
  | { type: 'nudge' }
  | { type: 'allowed'; value: boolean }
  | { type: 'grant'; linked: boolean; needsReauth: boolean; needsReauthAt?: string | null; needsReauthEvidence?: string | null; tokenRenewedAt?: string | null }
  | { type: 'session'; idToken: string | null }
  | { type: 'diagnostics-enabled'; value: boolean }
  | { type: 'call'; id: number; method: string; args: unknown[] }
  | { type: 'stop' };

const start = workerData as SyncWorkerStart;
const send = (m: Record<string, unknown>): void => { parentPort?.postMessage(m); };

let db: AppDatabase | null = null;
let engine: SyncEngine | null = null;
/** A sign-in the main process could not restore is asked for once, never in a loop. */
let sessionIdToken: string | null = null;
let sessionAsked = false;
let sessionWaiter: ((v: string | null) => void) | null = null;

function sessionFromMain(): Promise<string | null> {
  if (sessionIdToken) return Promise.resolve(sessionIdToken);
  if (sessionAsked) return Promise.resolve(null);
  sessionAsked = true;
  send({ type: 'need-session' });
  return new Promise((resolve) => { sessionWaiter = resolve; setTimeout(() => { if (sessionWaiter) { sessionWaiter(null); sessionWaiter = null; } }, 20_000); });
}

try {
  const diagLine = (line: SyncDiagLine): void => send({ type: 'diagnostic', line });
  configureSyncDiag({ enabled: start.diagEnabled ?? true, retainLocally: false, onLine: diagLine });
  db = openDatabase({ path: start.dbPath, key: Buffer.from(start.key) });
  engine = createSyncEngine({
    db: db.db, capabilities: db.capabilities,
    allowed: start.allowed,
    strictDrawer: start.strictDrawer ?? true,
    idToken: () => sessionFromMain(),
    onExchangeSuccess: () => send({ type: 'clear-reauth' }),
  });
  send({ type: 'ready' });
} catch (e) {
  // The main process hears this and runs the engine itself instead (electron/syncHost.ts), so a worker that cannot
  // build here costs the owner nothing but a line in the log.
  send({ type: 'fatal', error: (e as Error)?.message ?? 'sync worker failed to start' });
}

parentPort?.on('message', (m: FromMain) => {
  if (!engine || !db) { if (m.type !== 'stop') return; }
  switch (m.type) {
    case 'nudge':
      // One running exchange at most, one owed: instantSync already coalesces, and this only wakes it.
      engine?.service.nudge();
      return;
    case 'allowed':
      engine?.setAllowed(m.value);
      return;
    case 'grant':
      engine?.setGrant({
        linked: m.linked, needsReauth: m.needsReauth,
        needsReauthAt: m.needsReauthAt ?? null, needsReauthEvidence: m.needsReauthEvidence ?? null, tokenRenewedAt: m.tokenRenewedAt ?? null,
      });
      return;
    case 'session':
      sessionIdToken = m.idToken;
      if (sessionWaiter) { const w = sessionWaiter; sessionWaiter = null; w(m.idToken); }
      return;
    case 'diagnostics-enabled':
      setSyncDiagEnabled(m.value);
      return;
    case 'call': {
      const target = engine?.service as unknown as Record<string, unknown> | undefined;
      const fn = target?.[m.method];
      if (typeof fn !== 'function') { send({ type: 'result', id: m.id, ok: false, error: `no method ${m.method}` }); return; }
      Promise.resolve((fn as (...a: unknown[]) => unknown).apply(engine?.service, m.args))
        .then((value) => send({ type: 'result', id: m.id, ok: true, value }))
        .catch((e: unknown) => send({ type: 'result', id: m.id, ok: false, error: (e as Error)?.message ?? 'failed' }));
      return;
    }
    case 'stop':
      try { engine?.stop(); } catch { /* leaving anyway */ }
      try { db?.close(); } catch { /* leaving anyway */ }
      process.exit(0);
  }
});
