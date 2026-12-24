/**
 * The backup's expensive half, on its own thread: fold the write-ahead log, verify the database, write the encrypted copy.
 *
 * Why a worker: the Electron main process also serves every screen's local API. `wal_checkpoint(TRUNCATE)` waits for every
 * reader to let go of its snapshot, `quick_check` takes about 350 ms on a 77 MB shop and `writeBackup` (copy + SHA-256 +
 * scrypt, more with a Windows virus scanner reading the new file) another ~200 ms — all of them synchronous, and while they
 * run the whole program stops answering: a screen asks for a list and waits behind the backup. Here they run next to that
 * process instead of inside it.
 *
 * The owner's rule is «لازم يشتغل محلي ثم السرفر يشتغل»: the screen answers from the database first, the server work runs
 * behind it. This file is that "behind it" for the copy.
 */
import { parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import { openDatabase } from '../backend/src/core/database/connection';
import { writeBackupV3, type BackupHeader } from '../backend/src/modules/settings/backupFormat';
import { slimBackupCopy } from '../backend/src/core/database/backupSlim';
import { dataSignature } from '../backend/src/modules/settings/dataSignature';

/**
 * Two kinds of work come here, both of them reads of the same database: packing a copy, and the fingerprint that decides
 * whether a copy is needed at all. The fingerprint is 279 ms of row walking on his shop — the gate in front of every
 * automatic copy — and it has no business running on the thread that draws the screens either.
 */
export type JobKind = 'pack' | 'signature';
export interface PackJob { dbPath: string; outPath: string; key: number[]; password: string; now: string; slim?: boolean; kind?: JobKind }
/** How the copy got its complete database image: the log folded, folded after a second try, or taken from a snapshot. */
export type CheckpointOutcome = 'ok' | 'retried' | 'snapshot' | 'skipped';
export interface PackResult { header: BackupHeader; bytes: number; checkpoint?: CheckpointOutcome; checkpointMs?: number }

/**
 * Folds the write-ahead log back into the database so the copy is one complete file, and never blocks a screen doing it.
 *
 * This call used to be made on the main thread before the pack, and it is the one that could hang the program: a TRUNCATE
 * checkpoint needs every other connection to let go of its snapshot, so a screen in the middle of a long list held the whole
 * program behind it. Off that thread it cannot freeze anything, and a log it cannot fold is a recorded outcome rather than a
 * wait: TRUNCATE first, then PASSIVE (which takes what it can without asking anyone to wait), and if frames still remain a
 * complete snapshot is taken with VACUUM INTO — that image includes everything the log holds, so the copy is never missing
 * the rows he saved most recently. Only if even that fails is the raw file packed, and the result says `skipped` so the
 * service can log it.
 *
 * A second connection of our own is used: the program's live connection is not touched, and the database stays open to it.
 */
function foldLog(dbPath: string, key: Buffer, snapshotPath: string): { outcome: CheckpointOutcome; source: string } {
  let conn: ReturnType<typeof openDatabase> | null = null;
  try {
    conn = openDatabase({ path: dbPath, key });
    // busy=0 AND every frame copied: PASSIVE reports success while leaving frames behind when a reader holds an old snapshot
    const folded = (mode: 'TRUNCATE' | 'PASSIVE'): boolean => {
      const row = (conn!.db.pragma(`wal_checkpoint(${mode})`) as Array<Record<string, number>>)[0] ?? {};
      return Number(row.busy ?? 0) === 0 && Number(row.checkpointed ?? 0) >= Number(row.log ?? 0);
    };
    if (folded('TRUNCATE')) return { outcome: 'ok', source: dbPath };
    if (folded('PASSIVE')) return { outcome: 'retried', source: dbPath };
    conn.db.exec(`VACUUM INTO '${snapshotPath.replace(/'/g, "''")}'`);
    return { outcome: 'snapshot', source: snapshotPath };
  } catch {
    return { outcome: 'skipped', source: dbPath };
  } finally { try { conn?.close(); } catch { /* already closed */ } }
}

/** Reads the database with a second, read-only connection: the live one belongs to the program and is not touched here. */
function pack(job: PackJob): PackResult {
  const key = Buffer.from(job.key);
  const snapshotPath = `${job.outPath}.snapshot.tmp`;
  const started = Date.now();
  const { outcome, source } = foldLog(job.dbPath, key, snapshotPath);
  const checkpointMs = Date.now() - started;
  try {
    const probe = openDatabase({ path: source, key, readonly: true });
    try {
      const check = probe.db.pragma('quick_check') as Array<Record<string, string>>;
      // a damaged database never becomes a backup, and nothing on Drive is deleted for one
      if (!check.every((r) => Object.values(r)[0] === 'ok')) throw Object.assign(new Error('db_check_failed'), { code: 'db_check_failed' });
    } finally { probe.close(); }
    // Same rule as the local copy: the shop travels, the sync bookkeeping does not.
    const header = writeBackupV3({ dbPath: source, outPath: job.outPath, key, password: job.password, now: new Date(job.now),
      slim: (copyPath: string) => slimBackupCopy(copyPath, key, { plaintext: true }) });
    return { header, bytes: fs.statSync(job.outPath).size, checkpoint: outcome, checkpointMs };
  } finally {
    if (outcome === 'snapshot') fs.rmSync(snapshotPath, { force: true });   // the snapshot is ours; the live database never is
  }
}

/** The fingerprint of the shop's data: the same rows, the same order, the same digest as the inline reader in the service. */
async function signature(job: PackJob): Promise<void> {
  const conn = openDatabase({ path: job.dbPath, key: Buffer.from(job.key), readonly: true });
  try { parentPort?.postMessage({ ok: true, signature: await dataSignature(conn.db) }); }
  finally { conn.close(); }
}

async function main(): Promise<void> {
  const job = workerData as PackJob;
  if (job.kind === 'signature') { await signature(job); return; }
  parentPort?.postMessage({ ok: true, ...pack(job) });
}

void main().catch((e: unknown) => {
  const err = e as { code?: unknown; message?: unknown };
  const raw = typeof err?.code === 'string' ? err.code.replace(/[^\w]/g, '').slice(0, 30) : 'pack_failed';
  // A file that will not open with the database key is a database that cannot be verified: the owner reads the same
  // sentence either way («تعذّر التحقق من سلامة البيانات»), and nothing is uploaded or deleted for it.
  const code = raw === 'DB_KEY_INVALID' ? 'db_check_failed' : raw;
  const message = typeof err?.message === 'string' ? err.message.slice(0, 200) : 'pack failed';
  parentPort?.postMessage({ ok: false, code, message });
});
