/**
 * Starts the packing worker and waits for its answer.
 *
 * Kept separate from the worker itself so the service can be tested without Electron and so the worker path is decided
 * by the caller (main.ts passes the built file next to main.cjs).
 */
import { Worker } from 'node:worker_threads';
import type { BackupHeader } from '../backend/src/modules/settings/backupFormat';

export interface PackJob { dbPath: string; outPath: string; key: Buffer; password: string; now: Date; slim?: boolean }
export interface PackResult { header: BackupHeader; bytes: number }

/**
 * Packs a copy off the thread that serves the screens. `workerFile` is the built worker (`out/backup-worker.cjs` in the
 * program, the TypeScript source when a test runs it under tsx). A worker that cannot start, dies or never answers
 * rejects, and the caller records the failure like any other: nothing is uploaded and nothing on Drive is deleted.
 */
export function packBackupOffThread(job: PackJob, workerFile: string, opts?: { timeoutMs?: number; execArgv?: string[] }): Promise<PackResult> {
  const timeoutMs = opts?.timeoutMs ?? 10 * 60_000;
  return new Promise<PackResult>((resolve, reject) => {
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
      worker = new Worker(workerFile, {
        workerData: { dbPath: job.dbPath, outPath: job.outPath, key: Array.from(job.key), password: job.password, now: job.now.toISOString(), slim: job.slim === true },
        ...(opts?.execArgv ? { execArgv: opts.execArgv } : {}),
      });
    } catch (e) { clearTimeout(timer); reject(e); return; }
    worker.once('message', (m: { ok?: boolean; header?: BackupHeader; bytes?: number; code?: string; message?: string }) => {
      finish(() => (m?.ok && m.header
        ? resolve({ header: m.header, bytes: Number(m.bytes) })
        : reject(Object.assign(new Error(m?.message ?? 'pack_failed'), { code: m?.code ?? 'pack_failed' }))));
    });
    worker.once('error', (e) => finish(() => reject(e)));
    worker.once('exit', (code) => { if (code !== 0) finish(() => reject(Object.assign(new Error(`pack worker exited ${code}`), { code: 'pack_worker_exit' }))); });
  });
}
