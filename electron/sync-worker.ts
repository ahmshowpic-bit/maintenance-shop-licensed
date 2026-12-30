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
 * This file is only the thread's transport. The protocol and the engine's lifecycle are in electron/syncWorkerCore.ts,
 * which electron/sync-child.ts runs too when this thread cannot start at all. Nothing here may touch the window's thread.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { runSyncHost, type FromMain, type SyncHostStart } from './syncWorkerCore';

runSyncHost({
  send: (m) => { try { parentPort?.postMessage(m); } catch { /* the parent is gone */ } },
  onMessage: (cb) => { parentPort?.on('message', (m) => cb(m as FromMain)); },
  // A worker thread has no 'disconnect' event to wait for: when the parent goes away the thread is terminated with it.
  // Registering nothing is the correct answer here — calling process.exit() at registration time killed this host the
  // moment the core wired it up, 15ms after it reported ready, and left the program with no sync engine at all.
  onDisconnect: () => undefined,
}, workerData as SyncHostStart);
