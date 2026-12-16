import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { AppError } from '../errors';
import { openDatabase } from './connection';
import type { KeyringRecord } from './keyManager';
import { ensureSchemaObjects } from './ensureSchema';
import { APP_SCHEMA_MAX, loadMigrationFiles } from './migrator';
import { mergeLocalLock } from './restoreMerge';
import type { Db } from './connection';
import { extractBackup, type BackupHeader } from '../../modules/settings/backupFormat';

/**
 * Restoring a backup replaces the live database, which is open while the app runs — so it happens in two steps:
 *   1. stageRestore():  while running, verify the password/PIN + integrity + the schema, put the database in <data>/restore/ and
 *                       write the new keyring record (the backup's key, sealed for THIS Windows user). Nothing live is touched.
 *   2. applyPendingRestore(): at the NEXT start, before the database is opened, swap the files. The old database and config are
 *                       kept in <data>/backups/pre-restore-* so the swap can be undone; any failure rolls everything back.
 *
 * Two backup versions arrive here: the Windows one (v1, password-wrapped key) and the Android one (v2, key derived from the PIN).
 * Neither is opened by the running app: a read-only copy is checked, and the swap waits for the next start.
 */
export interface PendingRestore { version: 1; stagedAt: string; sourceName: string; record: KeyringRecord }

const restoreDir = (dataDir: string): string => path.join(dataDir, 'restore');
const pendingFile = (dataDir: string): string => path.join(restoreDir(dataDir), 'pending.json');
const STAGED_DB = 'shop.db';

export function hasPendingRestore(dataDir: string): boolean { return fs.existsSync(pendingFile(dataDir)); }

/** Left behind by a restore, read after the database opens: the journal that came with it needs a new identity. */
export const restoreMarker = (dataDir: string): string => path.join(dataDir, 'restore-applied.json');
export const hasRestoreMarker = (dataDir: string): boolean => fs.existsSync(restoreMarker(dataDir));

const damagedDb = (android: boolean): AppError => (android
  ? new AppError('VALIDATION_ERROR', 'الملف تالف. نزّل نسخة الأندرويد من جديد.', 422)
  : new AppError('VALIDATION_ERROR', 'قاعدة البيانات داخل النسخة الاحتياطية تالفة', 422));

const tooNew = (version: number): AppError => new AppError('VALIDATION_ERROR',
  `النسخة دي من إصدار أحدث من البرنامج (إصدار ${version}). حدّث البرنامج الأول وبعدها استرجعها.`, 422);

interface AppliedRow { version: number; name: string; checksum: string }

/**
 * The same rules the migrator applies at start-up, but read-only and on the staged copy: every schema_migrations row must be a
 * migration THIS build knows, with the same checksum, and the version must not be above APP_SCHEMA_MAX. Otherwise the app would
 * refuse the database at the next start (or, worse, open data it does not understand), so the restore is stopped here with a
 * sentence the owner can act on.
 */
function checkSchema(db: { prepare(sql: string): { all(): unknown } }, migrationsDir: string | undefined, android: boolean): number {
  const rows = db.prepare('SELECT version, name, checksum FROM schema_migrations ORDER BY version').all() as AppliedRow[];
  const version = rows.length ? rows[rows.length - 1]!.version : 0;
  if (version > APP_SCHEMA_MAX) throw tooNew(version);
  if (migrationsDir) {
    const known = new Map(loadMigrationFiles(migrationsDir).map((m) => [m.version, m]));
    for (const row of rows) {
      const file = known.get(row.version);
      if (!file) throw tooNew(row.version);
      if (file.checksum !== row.checksum) {
        throw new AppError('VALIDATION_ERROR',
          `النسخة مش متوافقة مع البرنامج الحالي (ملف الترقية ${row.version} مختلف). حدّث البرنامجين وخد نسخة جديدة.`, 422);
      }
    }
  }
  return version;
}

export function stageRestore(a: {
  dataDir: string; backupFile: string; password: string; sourceName: string;
  sealKey: (key: Buffer) => KeyringRecord;
  /** The shipped migrations folder: when given, the staged schema_migrations is compared with it before anything is written. */
  migrationsDir?: string;
  /** The live database: this device's app lock (code, recovery key, auto-lock options) and technicians are carried into the staged copy (restoreMerge.ts). Omit = plain replace. */
  localDb?: Db;
  now?: Date;
}): void {
  const dir = restoreDir(a.dataDir);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  try {
    const staged = path.join(dir, STAGED_DB);
    const { key, header }: { key: Buffer; header: BackupHeader } = extractBackup(a.backupFile, a.password, staged);   // wrong password/PIN or damaged file throw here
    const android = header.v === 2;
    let stagedVersion = 0;
    // the restored database must really open with the key from the backup and be intact
    let opened;
    try {
      try { opened = openDatabase({ path: staged, key, readonly: true }); } catch (first) {
        // A real Android file is written by SQLCipher 4 (its own page layout). This app's engine reads that only in "legacy=4" mode, so convert the
        // STAGED copy once to this app's native layout (same key, same data) and open it normally. A wrong PIN fails here too and keeps the same message.
        if (!android || !convertSqlcipher4(staged, key)) throw first;
        opened = openDatabase({ path: staged, key, readonly: true });
      }
    } catch {
      throw android
        ? new AppError('VALIDATION_ERROR', 'الرقم السري غلط أو الملف تالف. جرّب تاني، ولو نفس المشكلة اتأكد إن النسخة اتنقلت كاملة.', 422)
        : new AppError('VALIDATION_ERROR', 'تعذّر فتح قاعدة البيانات داخل النسخة الاحتياطية', 422);
    }
    try {
      const rows = opened.db.pragma('quick_check') as Array<Record<string, string>>;
      if (!rows.every((r) => Object.values(r)[0] === 'ok')) throw damagedDb(android);
      stagedVersion = checkSchema(opened.db, a.migrationsDir, android);
    } finally { opened.close(); }

    // A file that carries the tables only (an older Android build) lacks the views / triggers / indexes / search table: fill in what is MISSING
    // on the staged copy (never on live data), then check it again. Objects that exist are left alone.
    if (a.migrationsDir) {
      const rw = openDatabase({ path: staged, key });
      try {
        // only the objects this file's own version should already have: later ones belong to the upgrade that runs next
        const r = ensureSchemaObjects(rw.db, a.migrationsDir, rw.capabilities, undefined, stagedVersion);
        const fatal = r.failed.filter((f) => f.type !== 'index');       // an index that cannot be built (e.g. duplicate rows) only slows things down; a missing view or trigger breaks screens or money rules
        if (fatal.length) throw new AppError('VALIDATION_ERROR', `تعذّر تجهيز بنية الملف (${fatal.map((f) => f.name).join('، ')}). الملف لم يُسترجع.`, 422);
        const q = rw.db.pragma('quick_check') as Array<Record<string, string>>;
        if (!q.every((x) => Object.values(x)[0] === 'ok')) throw damagedDb(android);
        rw.db.pragma('journal_mode = DELETE');
      } finally { rw.close(); }
    }

    if (a.localDb) {
      let readable = true;
      try { a.localDb.prepare('SELECT 1 FROM settings LIMIT 1').get(); } catch { readable = false; }      // a damaged live database is a main reason to restore: then nothing local can be kept
      if (readable) {
        const rw = openDatabase({ path: staged, key });
        try {
          try { mergeLocalLock(rw.db, a.localDb); } catch {
            throw new AppError('INTERNAL_ERROR', 'تعذّر الإبقاء على قفل هذا الجهاز والفنيين أثناء الاستعادة. لم يتغيّر شيء في بياناتك.', 500);
          }
          const q = rw.db.pragma('quick_check') as Array<Record<string, string>>;
          if (!q.every((x) => Object.values(x)[0] === 'ok')) throw damagedDb(android);
          rw.db.pragma('journal_mode = DELETE');
        } finally { rw.close(); }
      }
    }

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
    // The database that just arrived carries the journal of whatever machine it came from: its sequence numbers are not
    // the ones this device published, and its instance id is not this device's. The queue keys a position by (device,
    // instance), so keeping the old id would hide everything the restored journal writes — exactly the L1 defect. The
    // marker is consumed after the database opens (the SQL is not available here).
    fs.writeFileSync(restoreMarker(a.dataDir), JSON.stringify({ at: new Date().toISOString(), source: pending.sourceName }));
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

/** Re-encrypts a SQLCipher 4 file (Android) into this app's native layout, in place, with the same raw key. False when the file is not that format or the key is wrong. */
function convertSqlcipher4(file: string, key: Buffer): boolean {
  const hex = key.toString('hex');
  let d: InstanceType<typeof Database> | undefined;
  try {
    d = new Database(file);
    d.pragma(`cipher = 'sqlcipher'`); d.pragma('legacy = 4'); d.pragma(`key = "x'${hex}'"`);
    d.prepare('SELECT count(*) FROM sqlite_master').get();                 // wrong key / other format throws here
    d.pragma('journal_mode = DELETE');
    d.pragma('legacy = 0'); d.pragma(`rekey = "x'${hex}'"`);
    d.close(); d = undefined;
    return true;
  } catch { try { d?.close(); } catch { /* ignore */ } return false; }
}
