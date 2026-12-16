/**
 * The queue, watched while the program is open: a change made on the other device lands here in seconds instead of on the
 * next launch. Same merge, same questions, same cursor — this only decides WHEN to read, never how a row is applied.
 *
 * There is no push channel to subscribe to: the client speaks Firestore's REST API, and its streaming API is gRPC-only. So
 * "listening" here is a short read of the queue on a timer, from the cursor the exchange keeps. That is also why it is safe
 * to stop and start: a resumed watch continues exactly where the last one got to, and a document that arrives twice (once by
 * this watch, once by the run-on-open drain) is applied once, because the cursor and the per-row journal position move.
 */
import type { ADb } from '../database/adb';
import type { FirestoreClient } from './firestoreClient';
import { applyRemote } from './firestore';

export interface QueueWatch {
  stop(): void;
  running(): boolean;
  /** one pass now, as the timer would do it (used by the proof and by a resume) */
  tick(): Promise<{ read: number; applied: number }>;
}

export interface WatchOptions {
  /** how often the queue is read while open; the shop phone pays for every read */
  intervalMs?: number;
  /** the devices to read; discovered once, then kept */
  peers?: string[];
  onApplied?: (n: number) => void;
}

export function watchQueue(db: ADb, client: FirestoreClient, device: string, opts: WatchOptions = {}): QueueWatch {
  const interval = Math.max(2000, opts.intervalMs ?? 12_000);
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let peers: string[] = opts.peers ?? [];
  // one pass at a time, and a caller that asks for a pass while one is running waits for it instead of skipping: the proof
  // and a resume both depend on "tick means the queue has been read when this returns"
  let chain: Promise<unknown> = Promise.resolve();

  const discover = async (): Promise<string[]> => {
    if (peers.length) return peers;
    peers = (await client.devices()).filter((d) => d !== device);
    return peers;
  };

  const pass = async (): Promise<{ read: number; applied: number }> => {
    let read = 0, applied = 0;
    try {
      for (const peer of await discover()) {
        for (;;) {
          const one = await applyRemote(db, client, peer);
          if (one.read === 0) break;
          read += one.read;
          applied += Object.values(one.applied?.inserted ?? {}).reduce((s, n) => s + n, 0)
            + Object.values(one.applied?.updated ?? {}).reduce((s, n) => s + n, 0);
        }
      }
      if (applied && opts.onApplied) opts.onApplied(applied);
    } catch {
      // A dead watch is silent by design: the run-on-open path is still there, the card says nothing, he clicks nothing.
      // The next tick tries again — a dropped connection comes back by itself.
    }
    return { read, applied };
  };

  const tick = (): Promise<{ read: number; applied: number }> => {
    const p = chain.then(() => pass());
    chain = p.catch(() => undefined);
    return p;
  };

  const loop = (): void => {
    if (stopped) return;
    timer = setTimeout(async () => {
      await tick();
      loop();
    }, interval);
    // never hold the process open just for a watch
    (timer as unknown as { unref?: () => void }).unref?.();
  };

  void tick().then(() => loop());

  return {
    stop(): void { stopped = true; if (timer) clearTimeout(timer); timer = null; },
    running: (): boolean => !stopped,
    tick,
  };
}
