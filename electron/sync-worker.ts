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
 * What crosses the boundary, and nothing else:
 *  - licence gate (allowed) and the Google session, both pushed by the main process;
 *  - a nudge after a committed write (fire and forget);
 *  - method calls for the screens (pairing, review, compare, conflicts, …), answered by id;
 *  - the status the card draws, answered by id with a cache in the main process.
 * The payments a remote change needs are written here, through a container built on this thread's connection: no write
 * ever crosses back into the window's thread inside a transaction.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { openDatabase, type AppDatabase } from '../backend/src/core/database/connection';
import { buildContainer } from '../backend/src/container';
import { SyncService } from '../backend/src/modules/sync/sync.service';
import { loadFirestoreConfig } from '../backend/src/core/sync/firestoreConfig';

export interface SyncWorkerStart {
  dbPath: string; key: number[];
  /** License feature gate as the main process sees it at start; updated by messages afterwards. */
  allowed: boolean;
  strictDrawer?: boolean;
  /** Written by the diagnostics recorder; a second file would be misleading, so it is passed in. */
  diagFile?: string;
}
type FromMain =
  | { type: 'nudge' }
  | { type: 'allowed'; value: boolean }
  | { type: 'grant'; linked: boolean; needsReauth: boolean; needsReauthAt?: string | null; needsReauthEvidence?: string | null; tokenRenewedAt?: string | null }
  | { type: 'session'; idToken: string | null }
  | { type: 'call'; id: number; method: string; args: unknown[] }
  | { type: 'stop' };

const start = workerData as SyncWorkerStart;
const send = (m: Record<string, unknown>): void => { parentPort?.postMessage(m); };

let db: AppDatabase | null = null;
let sync: SyncService | null = null;
let allowed = start.allowed;
let grant: { linked: boolean; needsReauth: boolean; needsReauthAt?: string | null; needsReauthEvidence?: string | null; tokenRenewedAt?: string | null } = { linked: false, needsReauth: false };
/** The session the main process handed over; a sign-in it could not restore is asked for once, never in a loop. */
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

function build(): void {
  db = openDatabase({ path: start.dbPath, key: Buffer.from(start.key) });
  const c = buildContainer({
    db: db.db, capabilities: db.capabilities,
    strictDrawer: start.strictDrawer ?? true,
    hasFeature: () => true,          // the licence gate for sync itself is the `allowed` flag below
  });
  sync = new SyncService({
    db: db.db, device: 'pc', peer: 'android',
    syncAllowed: () => allowed,
    // A remote payment is written here, on this thread's connection, exactly as a typed one is.
    addPayment: (repairId, a) => {
      c.services.devices.addPayment(repairId, { amount: a.amount, note: a.note, paidAt: a.paidAt });
      const row = db!.db.prepare('SELECT id FROM repair_payments WHERE repair_id = ? AND paid_at = ? ORDER BY id DESC LIMIT 1').get(repairId, a.paidAt) as { id: number } | undefined;
      return row?.id ?? null;
    },
    firebase: () => loadFirestoreConfig(),
    grantState: () => grant,
    onExchangeSuccess: () => send({ type: 'clear-reauth' }),
    dashboard: async (month?: string) => c.services.reports.dashboard(new Date(), month),
    // The Google grant belongs to the main process (it owns the Drive link). Ask it for a signed-in session when the
    // engine needs one; it answers once per request and never blocks the window.
    restoreSession: async () => {
      const idToken = await sessionFromMain();
      if (!idToken) return false;
      const cfg = loadFirestoreConfig();
      if (!cfg) return false;
      const { signInQueueWithIdToken } = await import('../backend/src/core/sync/firebaseSession');
      const s = await signInQueueWithIdToken(cfg, idToken, () => sync?.sessionDied());
      sync!.setQueueSession(s.client, s.idToken, { app: s.app });
      return true;
    },
  });
  sync.startAutoRun(5_000);
  send({ type: 'ready' });
}

parentPort?.on('message', (m: FromMain) => {
  if (!sync || !db) { if (m.type !== 'stop') return; }
  switch (m.type) {
    case 'nudge':
      // One running exchange at most, one owed: instantSync already coalesces, and this only wakes it.
      sync?.nudge();
      return;
    case 'allowed':
      allowed = m.value;
      if (!allowed) sync?.stopAutoRun(); else sync?.startAutoRun(5_000);
      return;
    case 'grant':
      grant = { linked: m.linked, needsReauth: m.needsReauth, needsReauthAt: m.needsReauthAt ?? null, needsReauthEvidence: m.needsReauthEvidence ?? null, tokenRenewedAt: m.tokenRenewedAt ?? null };
      return;
    case 'session':
      sessionIdToken = m.idToken;
      if (sessionWaiter) { const w = sessionWaiter; sessionWaiter = null; w(m.idToken); }
      return;
    case 'call': {
      const fn = (sync as unknown as Record<string, unknown>)[m.method];
      if (typeof fn !== 'function') { send({ type: 'result', id: m.id, ok: false, error: `no method ${m.method}` }); return; }
      Promise.resolve((fn as (...a: unknown[]) => unknown).apply(sync, m.args))
        .then((value) => send({ type: 'result', id: m.id, ok: true, value }))
        .catch((e: unknown) => send({ type: 'result', id: m.id, ok: false, error: (e as Error)?.message ?? 'failed' }));
      return;
    }
    case 'stop':
      try { sync?.stopAutoRun(); sync?.stopWatch(); } catch { /* leaving anyway */ }
      try { db?.close(); } catch { /* leaving anyway */ }
      process.exit(0);
  }
});

try { build(); } catch (e) {
  send({ type: 'fatal', error: (e as Error)?.message ?? 'sync worker failed to start' });
}
