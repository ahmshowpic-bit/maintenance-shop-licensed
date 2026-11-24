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
import { extractBackup, readBackupHeader, writeBackup } from './backupFormat';

export interface BackupOptions {
  dbPath: string; dir: string; key: Buffer;
  /** Seals a key for THIS Windows user (production only). Without it, restoring is not offered. */
  sealKey?: (key: Buffer) => KeyringRecord;
  /** Called after the "staged" answer was sent: the app restarts so the restore is applied before the database opens. */
  onRestoreStaged?: () => void;
}
export interface BackupInfo { name: string; size: number; createdAt: string }

/** Names are generated here and nothing else is ever opened (no path traversal through the API). */
export const BACKUP_NAME = /^backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.msbak$/;
/** New backups use a 4-digit password; older backups with longer passwords can still be verified/restored. */
export const PASSWORD_PATTERN = /^\d{4}$/;
export const MAX_IMPORT_BYTES = 4 * 1024 * 1024 * 1024;

export class BackupService {
  constructor(private readonly db: Db, private readonly opts: BackupOptions, private readonly settings: SettingsRepository) {}

  get dir(): string { return this.opts.dir; }

  list(): BackupInfo[] {
    if (!fs.existsSync(this.opts.dir)) return [];
    return fs.readdirSync(this.opts.dir).filter((n) => BACKUP_NAME.test(n)).map((name) => {
      const st = fs.statSync(path.join(this.opts.dir, name));
      return { name, size: st.size, createdAt: st.mtime.toISOString() };
    }).sort((a, b) => b.name.localeCompare(a.name));
  }

  create(password: string, now: Date = new Date()): BackupInfo {
    if (!PASSWORD_PATTERN.test(password)) throw new AppError('VALIDATION_ERROR', 'كلمة المرور يجب أن تكون 4 أرقام فقط', 422);
    const name = `backup-${now.toISOString().slice(0, 19).replace(/:/g, '-')}.msbak`;
    const out = path.join(this.opts.dir, name);
    if (fs.existsSync(out)) throw new AppError('CONFLICT', 'تم أخذ نسخة في نفس الثانية. أعد المحاولة بعد لحظة.', 409);
    // make shop.db complete on disk (single-user app: nothing writes while this synchronous copy runs)
    this.db.pragma('wal_checkpoint(TRUNCATE)');
    const header = writeBackup({ dbPath: this.opts.dbPath, outPath: out, key: this.opts.key, password, now });
    this.settings.set('last_backup_at', header.createdAt);
    return { name, size: fs.statSync(out).size, createdAt: header.createdAt };
  }

  private pathOf(name: string): string {
    if (!BACKUP_NAME.test(name)) throw new AppError('NOT_FOUND', 'النسخة غير موجودة', 404);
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
    stageRestore({ dataDir: path.dirname(this.opts.dbPath), backupFile: this.pathOf(name), password, sourceName: name, sealKey: this.opts.sealKey });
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
      const name = `backup-${header.createdAt.slice(0, 19).replace(/:/g, '-')}.msbak`;
      if (!BACKUP_NAME.test(name)) throw new AppError('VALIDATION_ERROR', 'تاريخ النسخة غير صالح', 422);
      const dest = path.join(this.opts.dir, name);
      if (fs.existsSync(dest)) throw new AppError('CONFLICT', 'هذه النسخة موجودة بالفعل', 409);
      fs.renameSync(tmp, dest);
      return { name, size: fs.statSync(dest).size, createdAt: header.createdAt };
    } finally { fs.rmSync(tmp, { force: true }); }
  }
}
