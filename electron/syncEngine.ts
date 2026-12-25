/**
 * The sync engine, built the same way wherever it runs.
 *
 * Two hosts, one engine:
 *  - the worker thread (electron/sync-worker.ts) — the normal case, so an exchange never sits on the thread that draws
 *    the screens;
 *  - the main process itself (electron/syncHost.ts) — only when that thread cannot start or keeps dying, so a broken
 *    worker can never leave the shop with no sync at all.
 *
 * Both call this factory, so the fallback is the same engine with the same budgets (the 250 ms publish and 250 ms drain
 * passes in core/sync/firestore), not a second, weaker implementation that would drift.
 *
 * What the engine needs from whoever hosts it: the licence gate, the Google grant state, and a signed-in session when it
 * asks for one. On the worker those arrive as messages from the main process; in the fallback they are closures over the
 * same main-process values.
 */
import type { Db, DbCapabilities } from '../backend/src/core/database/connection';
import { buildContainer } from '../backend/src/container';
import { SyncService } from '../backend/src/modules/sync/sync.service';
import { loadFirestoreConfig } from '../backend/src/core/sync/firestoreConfig';

export interface EngineGrant {
  linked: boolean; needsReauth: boolean;
  needsReauthAt?: string | null; needsReauthEvidence?: string | null; tokenRenewedAt?: string | null;
}

export interface SyncEngineOptions {
  db: Db;
  capabilities: DbCapabilities;
  /** The licence gate as it stands when the engine is built; setAllowed keeps it current afterwards. */
  allowed: boolean;
  strictDrawer?: boolean;
  /** The Google grant belongs to the main process: it hands over a signed-in session when the engine asks for one. */
  idToken: () => Promise<string | null>;
  /** A finished exchange: any stale «re-link» flag on the Drive link can be cleared. */
  onExchangeSuccess?: () => void;
}

export interface SyncEngine {
  service: SyncService;
  setAllowed(value: boolean): void;
  setGrant(g: EngineGrant): void;
  setQueueSession(idToken: string | null): void;
  stop(): void;
}

export function createSyncEngine(o: SyncEngineOptions): SyncEngine {
  const container = buildContainer({
    db: o.db, capabilities: o.capabilities,
    strictDrawer: o.strictDrawer ?? true,
    hasFeature: () => true,          // the licence gate for sync itself is the `allowed` flag below
  });
  let allowed = o.allowed;
  let grant: EngineGrant = { linked: false, needsReauth: false };
  /** The session the host handed over; a sign-in it could not restore is asked for once, never in a loop. */
  let sessionIdToken: string | null = null;
  let sessionAsked = false;

  const askHostForSession = (): Promise<string | null> => {
    if (sessionIdToken) return Promise.resolve(sessionIdToken);
    if (sessionAsked) return Promise.resolve(null);
    sessionAsked = true;
    return o.idToken();
  };

  const service = new SyncService({
    db: o.db, device: 'pc', peer: 'android',
    syncAllowed: () => allowed,
    // A remote payment is written here, on this connection, exactly as a typed one is.
    addPayment: (repairId, a) => {
      container.services.devices.addPayment(repairId, { amount: a.amount, note: a.note, paidAt: a.paidAt });
      const row = o.db.prepare('SELECT id FROM repair_payments WHERE repair_id = ? AND paid_at = ? ORDER BY id DESC LIMIT 1').get(repairId, a.paidAt) as { id: number } | undefined;
      return row?.id ?? null;
    },
    firebase: () => loadFirestoreConfig(),
    grantState: () => grant,
    onExchangeSuccess: () => { try { o.onExchangeSuccess?.(); } catch { /* a cleared flag is not worth an exception */ } },
    dashboard: async (month?: string) => container.services.reports.dashboard(new Date(), month),
    // The Google grant belongs to the host (it owns the Drive link). Ask it for a signed-in session when the engine needs
    // one; it answers once per request and never blocks the window.
    restoreSession: async () => {
      const idToken = await askHostForSession();
      if (!idToken) return false;
      const cfg = loadFirestoreConfig();
      if (!cfg) return false;
      const { signInQueueWithIdToken } = await import('../backend/src/core/sync/firebaseSession');
      const s = await signInQueueWithIdToken(cfg, idToken, () => service.sessionDied());
      service.setQueueSession(s.client, s.idToken, { app: s.app });
      return true;
    },
  });
  service.startAutoRun(5_000);

  return {
    service,
    setAllowed: (value) => {
      allowed = value;
      if (!allowed) service.stopAutoRun(); else service.startAutoRun(5_000);
    },
    setGrant: (g) => {
      grant = {
        linked: g.linked, needsReauth: g.needsReauth,
        needsReauthAt: g.needsReauthAt ?? null, needsReauthEvidence: g.needsReauthEvidence ?? null, tokenRenewedAt: g.tokenRenewedAt ?? null,
      };
    },
    setQueueSession: (idToken) => { sessionIdToken = idToken; },
    stop: () => {
      try { service.stopAutoRun(); service.stopWatch(); } catch { /* leaving anyway */ }
    },
  };
}
