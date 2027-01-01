/**
 * The sync engine's own host: everything the engine needs to live outside the window's thread.
 *
 * Two hosts run this same code — electron/sync-worker.ts (a worker thread, the normal case) and
 * electron/sync-child.ts (a separate process, used when the thread cannot start). Only the way a message leaves and
 * arrives differs, so the protocol and the engine's lifecycle live here once.
 *
 * The rule it serves: the thread that serves the window's screens must never run the exchange. A host that cannot start
 * is replaced by the other kind of host, and a session with neither leaves sync off and says so — the journal keeps the
 * changes and the next launch sends them. Nothing is ever run on the API's thread to cover for a broken host.
 */
import { configureSyncDiag, setSyncDiagEnabled, type SyncDiagLine } from '../backend/src/core/sync/diagnostics';
import { openDatabase, type AppDatabase } from '../backend/src/core/database/connection';
import { createSyncEngine, type SyncEngine } from './syncEngine';

export interface SyncHostStart {
  dbPath: string; key: number[];
  /** Licence feature gate as the main process sees it at start; updated by messages afterwards. */
  allowed: boolean;
  strictDrawer?: boolean;
  diagEnabled?: boolean;
}

export type FromMain =
  | { type: 'nudge' }
  | { type: 'allowed'; value: boolean }
  | { type: 'grant'; linked: boolean; needsReauth: boolean; needsReauthAt?: string | null; needsReauthEvidence?: string | null; tokenRenewedAt?: string | null }
  | { type: 'session'; idToken: string | null }
  | { type: 'diagnostics-enabled'; value: boolean }
  | { type: 'call'; id: number; method: string; args: unknown[] }
  | { type: 'stop' };

/** What a host needs from its transport: send one message out, and hear the main process's messages. */
export interface SyncHostPeer {
  send(m: Record<string, unknown>): void;
  onMessage(cb: (m: FromMain) => void): void;
  /** Called when the main process goes away, so an orphaned host does not keep a database open. */
  onDisconnect(cb: () => void): void;
}

export function runSyncHost(peer: SyncHostPeer, start: SyncHostStart): void {
  const send = (m: Record<string, unknown>): void => peer.send(m);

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
    // Every pass reports its identity line here, and the host writes it to the log file. This is the only path from the
    // engine's thread to app.log, and without it the line existed but nobody could read it.
    try { engine.service.setPassReporter((text) => send({ type: 'log', level: 'INFO', text: `sync: ${text}` })); } catch { /* the engine still runs */ }
    send({ type: 'ready' });
  } catch (e) {
    // The main process hears this and starts the other kind of host instead (electron/syncHost.ts), so a host that
    // cannot build here costs the owner nothing but a line in the log.
    send({ type: 'fatal', error: (e as Error)?.message ?? 'sync host failed to start' });
  }

  peer.onDisconnect(() => {
    try { engine?.stop(); } catch { /* leaving anyway */ }
    try { db?.close(); } catch { /* leaving anyway */ }
    process.exit(0);
  });

  peer.onMessage((m: FromMain) => {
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
}
