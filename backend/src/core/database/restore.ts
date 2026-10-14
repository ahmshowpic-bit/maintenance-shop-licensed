import fs from 'node:fs';
import path from 'node:path';
import { AppError } from '../errors';
import { openDatabase } from './connection';
import type { KeyringRecord } from './keyManager';
import { extractBackup } from '../../modules/settings/backupFormat';

/**
 * Restoring a backup replaces the live database, which is open while the app runs — so it happens in two steps:
 *   1. stageRestore():  while running, verify the password + integrity, put the database in <data>/restore/ and write the new
 *                       keyring record (the backup's key, sealed for THIS Windows user). Nothing live is touched.
 *   2. applyPendingRestore(): at the NEXT start, before the database is opened, swap the files. The old database and config are
 *                       kept in <data>/backups/pre-restore-* so the swap can be undone; any failure rolls everything back.
 */
export interface PendingRestore { version: 1; stagedAt: string; sourceName: string; record: KeyringRecord }

const restoreDir = (dataDir: string): string => path.join(dataDir, 'restore');
const pendingFile = (dataDir: string): string => path.join(restoreDir(dataDir), 'pending.json');
const STAGED_DB = 'shop.db';

export function hasPendingRestore(dataDir: string): boolean { return fs.existsSync(pendingFile(dataDir)); }

export function stageRestore(a: { dataDir: string; backupFile: string; password: string; sourceName: string; sealKey: (key: Buffer) => KeyringRecord; now?: Date }): void {
  const dir = restoreDir(a.dataDir);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  try {
    const staged = path.join(dir, STAGED_DB);
    const { key } = extractBackup(a.backupFile, a.password, staged);          // wrong password / damaged file throw here
    // the restored database must really open with the key from the backup and be intact
    let opened;
    try { opened = openDatabase({ path: staged, key, readonly: true }); } catch { throw new AppError('VALIDATION_ERROR', 'تعذّر فتح قاعدة البيانات داخل النسخة الاحتياطية', 422); }
    try {
      const rows = opened.db.pragma('quick_check') as Array<Record<string, string>>;
      if (!rows.every((r) => Object.values(r)[0] === 'ok')) throw new AppError('VALIDATION_ERROR', 'قاعدة البيانات داخل النسخة الاحتياطية تالفة', 422);
      opened.db.prepare('SELECT COUNT(*) FROM schema_migrations').get();
    } finally { opened.close(); }

    const pending: PendingRestore = { version: 1, stagedAt: (a.now ?? new Date()).toISOString(), sourceName: a.sourceName, record: a.sealKey(key) };
    const tmp = `${pendingFile(a.dataDir)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(pending, null, 2));
    fs.renameSync(tmp, pendingFile(a.dataDir));                                // pending.json is written LAST: its presence = ready to apply
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

export interface ApplyResult { applied: boolean; preRestoreDb?: string; error?: string }

/** Call at start-up BEFORE the keyring is read and the database opened. Never throws: on any problem the old data stays in place. */
export function applyPendingRestore(a: { dataDir: string; store: { save(record: KeyringRecord): void }; now?: Date }): ApplyResult {
  if (!hasPendingRestore(a.dataDir)) return { applied: false };
  const dir = restoreDir(a.dataDir);
  const dbPath = path.join(a.dataDir, 'shop.db');
  const staged = path.join(dir, STAGED_DB);
  const moved: Array<[string, string]> = [];                                  // [original, kept copy] for rollback
  let swapped = false;
  try {
    const pending = JSON.parse(fs.readFileSync(pendingFile(a.dataDir), 'utf8')) as PendingRestore;
    if (pending.version !== 1 || !pending.record || !fs.existsSync(staged)) throw new Error('restore data is incomplete');

    const stamp = (a.now ?? new Date()).toISOString().slice(0, 19).replace(/:/g, '-');
    const keep = path.join(a.dataDir, 'backups');
    fs.mkdirSync(keep, { recursive: true });
    const preDb = path.join(keep, `pre-restore-${stamp}.db`);
    for (const suffix of ['', '-wal', '-shm']) {
      if (fs.existsSync(dbPath + suffix)) { fs.renameSync(dbPath + suffix, preDb + suffix); moved.push([dbPath + suffix, preDb + suffix]); }
    }
    const config = path.join(a.dataDir, 'config.json');
    if (fs.existsSync(config)) fs.copyFileSync(config, path.join(keep, `pre-restore-${stamp}.config.json`));

    fs.renameSync(staged, dbPath); swapped = true;
    a.store.save(pending.record);                                              // last step: the new key becomes the keyring
    fs.rmSync(dir, { recursive: true, force: true });
    return { applied: true, preRestoreDb: preDb };
  } catch (e) {
    try {
      if (swapped) fs.rmSync(dbPath, { force: true });
      for (const [orig, kept] of moved.reverse()) fs.renameSync(kept, orig);
      fs.rmSync(dir, { recursive: true, force: true });                        // do not retry a broken restore at every start
    } catch { /* nothing more we can do; originals were only renamed, never deleted */ }
    return { applied: false, error: e instanceof Error ? e.message : String(e) };
  }
}
