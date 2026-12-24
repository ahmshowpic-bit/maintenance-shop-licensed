import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import type { Db } from '../../core/database/connection';
import type { SettingsRepository } from '../../core/database/coreRepositories';
import type { KeyringRecord } from '../../core/database/keyManager';
import { stageRestore } from '../../core/database/restore';
import { AppError } from '../../core/errors';
import { ANDROID_BACKUP_NAME, ANY_BACKUP_NAME, BACKUP_NAME, extractBackup, readBackupHeader, sweepBackupParts, writeBackupV3, type BackupHeader } from './backupFormat';
import { slimBackupCopy } from '../../core/database/backupSlim';

export interface BackupOptions {
  dbPath: string; dir: string; key: Buffer;
  /** Seals a key for THIS Windows user (production only). Without it, restoring is not offered. */
  sealKey?: (key: Buffer) => KeyringRecord;
  /** Called after the "staged" answer was sent: the app restarts so the restore is applied before the database opens. */
  onRestoreStaged?: () => void;
  /** The shipped migrations folder: the staged backup's schema_migrations is compared with it before the swap is prepared. */
  migrationsDir?: string;
  /**
   * Packs the copy (fold the log, verify the database, write the encrypted file) somewhere other than the thread that serves
   * the screens: in the program that is a worker thread. Absent = packed inline, which is right for tests and headless runs.
   */
  packBackup?: (a: { dbPath: string; outPath: string; key: Buffer; password: string; now: Date }) => Promise<{ header: BackupHeader; bytes: number; checkpoint?: string }>;
}
export interface BackupInfo { name: string; size: number; createdAt: string }

/** Names are generated here and nothing else is ever opened (no path traversal through the API).
 *  Two kinds share the folder: this program's own backups (backup-*) and Android backups imported from the phone
 *  (android-backup-*, see backupFormat.ts). The name is the only thing the API ever passes around. */
export { ANDROID_BACKUP_NAME, ANY_BACKUP_NAME, BACKUP_NAME };
/** New backups use a 4-digit password; older backups with longer passwords can still be verified/restored. */
export const PASSWORD_PATTERN = /^\d{4}$/;
export const MAX_IMPORT_BYTES = 4 * 1024 * 1024 * 1024;

export class BackupService {
  constructor(private readonly db: Db, private readonly opts: BackupOptions, private readonly settings: SettingsRepository) {
    // A copy is written as <name>.part and renamed only when it is complete (backupFormat.ts), so a program killed in the
    // middle of one leaves a part, never a half file wearing a backup's name. Those parts are swept here, once, at start.
    sweepBackupParts(this.opts.dir);
  }

  get dir(): string { return this.opts.dir; }

  list(): BackupInfo[] {
    if (!fs.existsSync(this.opts.dir)) return [];
    return fs.readdirSync(this.opts.dir).filter((n) => ANY_BACKUP_NAME.test(n)).map((name) => {
      const st = fs.statSync(path.join(this.opts.dir, name));
      return { name, size: st.size, createdAt: st.mtime.toISOString() };
    }).sort((a, b) => b.name.localeCompare(a.name));
  }

  async create(password: string, now: Date = new Date()): Promise<BackupInfo> {
    if (!PASSWORD_PATTERN.test(password)) throw new AppError('VALIDATION_ERROR', 'كلمة المرور يجب أن تكون 4 أرقام فقط', 422);
    const name = `backup-${now.toISOString().slice(0, 19).replace(/:/g, '-')}.msbak`;
    const out = path.join(this.opts.dir, name);
    if (fs.existsSync(out)) throw new AppError('CONFLICT', 'تم أخذ نسخة في نفس الثانية. أعد المحاولة بعد لحظة.', 409);
    // Everything expensive — folding the write-ahead log, the health check, the copy and its encryption — runs on the packing
    // worker when the program has one: this is the button he presses, and the screen that shows its result must not stop
    // answering while 77 MB is written. What the copy guarantees is unchanged: the bytes go to `<name>.part` and only a
    // complete, readable file gets a backup's name (backupFormat.ts), and the container is the same v3 file the phone reads.
    const packInline = (): { header: BackupHeader; bytes: number } => {
      // make shop.db complete on disk (single-user app: nothing writes while this synchronous copy runs)
      this.db.pragma('wal_checkpoint(TRUNCATE)');
      // The copy carries the shop, not this device's sync bookkeeping (backupSlim.ts): the journal alone was ~92% of it.
      const header = writeBackupV3({ dbPath: this.opts.dbPath, outPath: out, key: this.opts.key, password, now,
        slim: (copyPath) => slimBackupCopy(copyPath, this.opts.key, { plaintext: true }) });
      return { header, bytes: fs.statSync(out).size };
    };
    let made: { header: BackupHeader; bytes: number };
    if (this.opts.packBackup) {
      try { made = await this.opts.packBackup({ dbPath: this.opts.dbPath, outPath: out, key: this.opts.key, password, now }); }
      catch {
        // A worker that cannot run must never cost him his copy: do it here once, exactly as this button always did. The
        // copy's own header still proves its bytes, so a fallback here is the old behaviour, not a weaker one.
        made = packInline();
      }
    } else made = packInline();
    this.settings.set('last_backup_at', made.header.createdAt);
    return { name, size: made.bytes, createdAt: made.header.createdAt };
  }

  private pathOf(name: string): string {
    if (!ANY_BACKUP_NAME.test(name)) throw new AppError('NOT_FOUND', 'النسخة غير موجودة', 404);
    const p = path.join(this.opts.dir, name);
    if (!fs.existsSync(p)) throw new AppError('NOT_FOUND', 'النسخة غير موجودة', 404);
    return p;
  }
  filePath(name: string): string { return this.pathOf(name); }

  remove(name: string): void { fs.rmSync(this.pathOf(name)); }

  /** Proves the file is intact and the password is right, without touching the live database. */
  verify(name: string, password: string): { createdAt: string; dbBytes: number } {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'msbak-verify-'));
    try {
      const { header } = extractBackup(this.pathOf(name), password, path.join(tmp, 'shop.db'));
      return { createdAt: header.createdAt, dbBytes: header.dbBytes };
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }

  get canRestore(): boolean { return !!this.opts.sealKey && !!this.opts.onRestoreStaged; }
  get onRestoreStaged(): (() => void) | undefined { return this.opts.onRestoreStaged; }

  /** Step 1 of a restore (see core/database/restore.ts). The live database is not touched until the app restarts. */
  restore(name: string, password: string): { staged: true; name: string } {
    if (!this.opts.sealKey || !this.opts.onRestoreStaged) throw new AppError('INTERNAL_ERROR', 'الاسترجاع غير متاح في هذا الوضع', 503);
    stageRestore({ dataDir: path.dirname(this.opts.dbPath), backupFile: this.pathOf(name), password, sourceName: name, sealKey: this.opts.sealKey, localDb: this.db,
      ...(this.opts.migrationsDir ? { migrationsDir: this.opts.migrationsDir } : {}) });
    return { staged: true, name };
  }

  /** Adds a .msbak copied from another PC / USB stick. The raw bytes are the request body; the name comes from the file's own header. */
  async importFile(body: Readable, declaredBytes: number | null): Promise<BackupInfo> {
    if (declaredBytes !== null && declaredBytes > MAX_IMPORT_BYTES) throw new AppError('VALIDATION_ERROR', 'الملف كبير جداً', 413);
    fs.mkdirSync(this.opts.dir, { recursive: true });
    const tmp = path.join(this.opts.dir, `import-${crypto.randomBytes(6).toString('hex')}.tmp`);
    try {
      let bytes = 0;
      body.on('data', (c: Buffer) => { bytes += c.length; if (bytes > MAX_IMPORT_BYTES) body.destroy(new AppError('VALIDATION_ERROR', 'الملف كبير جداً', 413)); });
      await pipeline(body, fs.createWriteStream(tmp));
      const { header, dataOffset } = readBackupHeader(tmp);                     // throws if it is not a .msbak
      if (fs.statSync(tmp).size !== dataOffset + header.dbBytes) throw new AppError('VALIDATION_ERROR', 'الملف ناقص أو تالف', 422);
      // an Android backup keeps its own prefix, so the list shows where it came from
      const prefix = header.v === 2 ? 'android-backup' : 'backup';
      const name = `${prefix}-${header.createdAt.slice(0, 19).replace(/:/g, '-')}.msbak`;
      if (!ANY_BACKUP_NAME.test(name)) throw new AppError('VALIDATION_ERROR', 'تاريخ النسخة غير صالح', 422);
      const dest = path.join(this.opts.dir, name);
      if (fs.existsSync(dest)) throw new AppError('CONFLICT', 'هذه النسخة موجودة بالفعل', 409);
      fs.renameSync(tmp, dest);
      return { name, size: fs.statSync(dest).size, createdAt: header.createdAt };
    } finally { fs.rmSync(tmp, { force: true }); }
  }
}
