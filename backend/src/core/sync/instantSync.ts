/**
 * Instant steady-state sync: a local commit nudges the exchange immediately
 * (debounced a few hundred ms so a burst of saves publishes once), instead of
 * waiting for the next 5-second tick. The peer app holds a Firestore listener
 * while open: the app writes its change document, Firestore pushes it to the
 * listening peer at once, and the peer applies + acks immediately. The server
 * itself never "listens" — listening is the open app's job; a closed app
 * simply catches up from its cursor on open/reconnect.
 */
export const INSTANT_DEBOUNCE_MS = 200;

export interface InstantSync {
  /** Call after every successful local mutation / listener apply. Coalesces bursts. */
  nudge(): void;
  stop(): void;
  /** For proofs/diagnostics: exchanges actually started. */
  runs(): number;
}

export function createInstantSync(o: {
  run: () => Promise<unknown>;
  debounceMs?: number;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (h: unknown) => void;
  now?: () => number;
}): InstantSync {
  const debounce = o.debounceMs ?? INSTANT_DEBOUNCE_MS;
  const schedule = o.schedule ?? ((fn, ms) => setTimeout(fn, ms));
  const cancel = o.cancel ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let handle: unknown = null;
  let inFlight = false;
  let queued = false;
  let stopped = false;
  let runs = 0;

  const fire = (): void => {
    handle = null;
    if (stopped) return;
    if (inFlight) { queued = true; return; } // one rerun after, never a stack
    inFlight = true; runs += 1;
    void Promise.resolve().then(o.run).catch(() => undefined).finally(() => {
      inFlight = false;
      if (queued && !stopped) { queued = false; fire(); }
    });
  };

  return {
    nudge(): void {
      if (stopped) return;
      if (inFlight) { queued = true; return; }
      if (handle !== null) cancel(handle);
      handle = schedule(fire, debounce);
    },
    stop(): void { stopped = true; queued = false; if (handle !== null) { cancel(handle); handle = null; } },
    runs: () => runs,
  };
}

/** Process-wide registry: mutation paths nudge without knowing the sync service. */
let current: InstantSync | null = null;
export function registerInstantSync(s: InstantSync | null): void { current?.stop(); current = s; }
export function nudgeInstantSync(): void { current?.nudge(); }

/** Mutations that can carry shop data (never sync's own routes: no feedback loop). */
export function isSyncWorthyMutation(method: string, path: string): boolean {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
  if (path.startsWith('/sync')) return false;
  return true;
}
