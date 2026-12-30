/**
 * The sync engine, in its own process.
 *
 * Used when the worker thread cannot start (a native module the thread refuses to load, a resource limit, a build whose
 * worker entry is missing). Before this file the only alternative was building the engine in the main process, where its
 * synchronous database and hashing work stops the local API from answering screens — the program looks disconnected
 * while the service is running perfectly. A process has the same isolation the thread was there for, with none of that.
 *
 * Same protocol as the thread: it is the same electron/syncWorkerCore.ts. The start data arrives as JSON in
 * FM_SYNC_START, because a forked process has no workerData.
 */
import { runSyncHost, type FromMain, type SyncHostStart } from './syncWorkerCore';

const raw = process.env.FM_SYNC_START ?? '';
let start: SyncHostStart;
try {
  start = JSON.parse(raw) as SyncHostStart;
} catch {
  process.send?.({ type: 'fatal', error: 'sync child started without its settings' });
  process.exit(1);
  throw new Error('unreachable');
}

runSyncHost({
  send: (m) => { try { process.send?.(m); } catch { /* the parent is gone */ } },
  onMessage: (cb) => { process.on('message', (m) => cb(m as FromMain)); },
  onDisconnect: (cb) => { process.on('disconnect', cb); },   // the main process closed: do not keep the database open
}, start);
