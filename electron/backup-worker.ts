/**
 * The backup's expensive half, on its own thread: verify the database and write the encrypted copy.
 *
 * Why a worker: the Electron main process also serves every screen's local API. `quick_check` (about 350 ms on a
 * 77 MB shop) and `writeBackup` (copy + SHA-256 + scrypt, another ~200 ms, more with a Windows virus scanner reading
 * the new file) are synchronous calls, and while they run the whole program stops answering — a screen asks for a list
 * and waits behind the backup. Here they run next to that process instead of inside it.
 *
 * The owner's rule is «لازم يشتغل محلي ثم السرفر يشتغل»: the screen answers from the database first, the server work
 * runs behind it. This file is that "behind it" for the copy.
 */
import { parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import { openDatabase } from '../backend/src/core/database/connection';
import { writeBackup, type BackupHeader } from '../backend/src/modules/settings/backupFormat';
import { slimBackupCopy } from '../backend/src/core/database/backupSlim';

export interface PackJob { dbPath: string; outPath: string; key: number[]; password: string; now: string; slim?: boolean }
export interface PackResult { header: BackupHeader; bytes: number }

/** Reads the database with a second, read-only connection: the live one belongs to the program and is not touched here. */
function pack(job: PackJob): PackResult {
  const key = Buffer.from(job.key);
  const probe = openDatabase({ path: job.dbPath, key, readonly: true });
  try {
    const check = probe.db.pragma('quick_check') as Array<Record<string, string>>;
    // a damaged database never becomes a backup, and nothing on Drive is deleted for one
    if (!check.every((r) => Object.values(r)[0] === 'ok')) throw Object.assign(new Error('db_check_failed'), { code: 'db_check_failed' });
  } finally { probe.close(); }
  // Same rule as the local copy: the shop travels, the sync bookkeeping does not.
  const header = writeBackup({ dbPath: job.dbPath, outPath: job.outPath, key, password: job.password, now: new Date(job.now),
    ...(job.slim === false ? {} : { slim: (copyPath: string) => slimBackupCopy(copyPath, key) }) });
  return { header, bytes: fs.statSync(job.outPath).size };
}

try {
  parentPort?.postMessage({ ok: true, ...pack(workerData as PackJob) });
} catch (e) {
  const err = e as { code?: unknown; message?: unknown };
  const raw = typeof err?.code === 'string' ? err.code.replace(/[^\w]/g, '').slice(0, 30) : 'pack_failed';
  // A file that will not open with the database key is a database that cannot be verified: the owner reads the same
  // sentence either way («تعذّر التحقق من سلامة البيانات»), and nothing is uploaded or deleted for it.
  const code = raw === 'DB_KEY_INVALID' ? 'db_check_failed' : raw;
  const message = typeof err?.message === 'string' ? err.message.slice(0, 200) : 'pack failed';
  parentPort?.postMessage({ ok: false, code, message });
}
