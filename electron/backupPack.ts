/**
 * Runs one piece of backup work on a worker thread and waits for its answer.
 *
 * Kept separate from the worker itself so the service can be tested without Electron and so the worker path is decided
 * by the caller (main.ts passes the built file next to main.cjs).
 */
import { Worker } from 'node:worker_threads';
import type { BackupHeader } from '../backend/src/modules/settings/backupFormat';

export interface PackJob { dbPath: string; outPath: string; key: Buffer; password: string; now: Date; slim?: boolean }
/** `checkpoint` says how the worker got a complete database image: the log folded, folded after a second try, or a snapshot. */
export interface PackResult { header: BackupHeader; bytes: number; checkpoint?: string; checkpointMs?: number }

type Reply = { ok?: boolean; header?: BackupHeader; bytes?: number; checkpoint?: string; checkpointMs?: number; signature?: string; code?: string; message?: string };

/** Starts the worker, sends it one job, and settles with its answer or with why it never came. */
function runWorker(data: Record<string, unknown>, workerFile: string, opts?: { timeoutMs?: number; execArgv?: string[] }): Promise<Reply> {
  const timeoutMs = opts?.timeoutMs ?? 10 * 60_000;
  return new Promise<Reply>((resolve, reject) => {
    let settled = false;
    let worker: Worker;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate().catch(() => undefined);
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(Object.assign(new Error('pack_timeout'), { code: 'pack_timeout' }))), timeoutMs);
    try {
      worker = new Worker(workerFile, { workerData: data, ...(opts?.execArgv ? { execArgv: opts.execArgv } : {}) });
    } catch (e) { clearTimeout(timer); reject(e); return; }
    worker.once('message', (m: Reply) => finish(() => resolve(m ?? {})));
    worker.once('error', (e) => finish(() => reject(e)));
    worker.once('exit', (code) => { if (code !== 0) finish(() => reject(Object.assign(new Error(`pack worker exited ${code}`), { code: 'pack_worker_exit' }))); });
  });
}

/**
 * Packs a copy off the thread that serves the screens. `workerFile` is the built worker (`out/backup-worker.cjs` in the
 * program, the TypeScript source when a test runs it under tsx). A worker that cannot start, dies or never answers
 * rejects, and the caller records the failure like any other: nothing is uploaded and nothing on Drive is deleted.
 */
export async function packBackupOffThread(job: PackJob, workerFile: string, opts?: { timeoutMs?: number; execArgv?: string[] }): Promise<PackResult> {
  const m = await runWorker({ kind: 'pack', dbPath: job.dbPath, outPath: job.outPath, key: Array.from(job.key), password: job.password, now: job.now.toISOString(), slim: job.slim === true }, workerFile, opts);
  if (!(m.ok && m.header)) throw Object.assign(new Error(m.message ?? 'pack_failed'), { code: m.code ?? 'pack_failed' });
  return { header: m.header, bytes: Number(m.bytes), ...(m.checkpoint ? { checkpoint: m.checkpoint } : {}), ...(m.checkpointMs !== undefined ? { checkpointMs: Number(m.checkpointMs) } : {}) };
}

/**
 * Reads the shop's data fingerprint (the «only if the data changed» gate before an automatic copy) on the worker thread.
 * The rows and the digest are exactly what the inline reader produces; only the thread differs.
 */
export async function signatureOffThread(job: { dbPath: string; key: Buffer }, workerFile: string, opts?: { timeoutMs?: number; execArgv?: string[] }): Promise<string> {
  const m = await runWorker({ kind: 'signature', dbPath: job.dbPath, key: Array.from(job.key) }, workerFile, opts);
  if (!(m.ok && typeof m.signature === 'string')) throw Object.assign(new Error(m.message ?? 'signature_failed'), { code: m.code ?? 'signature_failed' });
  return m.signature;
}
