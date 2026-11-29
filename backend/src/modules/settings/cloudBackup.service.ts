import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Db } from '../../core/database/connection';
import type { KeyringRecord } from '../../core/database/keyManager';
import { stageRestore } from '../../core/database/restore';
import { AppError } from '../../core/errors';
import { ANDROID_BACKUP_NAME, readBackupHeader, writeBackup } from './backupFormat';
import { CloudError, cloudError, cloudText, type CloudDrive, type CloudFile, type UploadProgress } from './cloudDrive';

export const CLOUD_NAME = /^pc-backup-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})\.msbak$/;
export const CLOUD_PROPS = { app: 'fixmanager', platform: 'pc', format: 'msbak-v1' } as const;
export const RETRY_MINUTES = [15, 30, 60];
const DAY = 86_400_000;
const MAX_FILES = 40;

export interface CloudSeal { available(): boolean; enc(plain: string): string; dec(sealed: string): string }
/** One Windows notification: a manual backup says when it worked and when it failed; an automatic one only when it failed. */
export interface CloudNotice { kind: 'success' | 'failure'; message: string }
export interface CloudBackupOptions {
  dbPath: string; key: Buffer; stateFile: string; seal: CloudSeal; drive: CloudDrive;
  /** Non-secret diagnostics only. */
  log?: (level: string, message: string, extra?: Record<string, string | number>) => void;
  /** Called at most once per day when automatic backups keep failing. */
  onFailureNotice?: (message: string) => void;
  /** Called after a MANUAL backup (the button, or the first one right after linking): success or failure. */
  onNotice?: (n: CloudNotice) => void;
  /** Restoring an Android backup from Drive: seal the phone backup's key for THIS Windows user and restart after staging. */
  sealKey?: (key: Buffer) => KeyringRecord;
  onRestoreStaged?: () => void;
  /** The shipped migrations folder: the backup's schema_migrations is compared with it before a restore is staged. */
  migrationsDir?: string;
  now?: () => Date;
}

/** One backup the Android app left in the same hidden Drive folder. */
export interface AndroidBackup { id: string; name: string; createdAt: string; bytes: number; schemaVersion: number | null; newest: boolean }
const ANDROID_PROPS = { platform: 'android', format: 'msbak-v2' } as const;
/** Only the first bytes of a file are fetched to read its header (the header is a few hundred bytes). */
const HEADER_BYTES = 64 * 1024;
interface State {
  refreshTokenEnc?: string; passwordEnc?: string; connectedAt?: string; needsReauth?: boolean;
  lastBackupAt?: string; lastBytes?: number; lastDbSha?: string; lastError?: { code: string; message: string; at: string };
  failures?: number; nextAttemptAt?: string; lastNoticeDay?: string; lastSuccessDay?: string;
}
export type CloudStatus = {
  state: 'disconnected' | 'connecting' | 'connected' | 'needs_reauth'; busy: boolean;
  lastBackupAt: string | null; lastBytes: number | null; count: number | null; lastError: { code: string; message: string } | null;
  /** Live progress of the running backup (null when nothing is running). */
  progress: { phase: 'packing' | 'uploading' | 'downloading' | 'verifying' | 'listing' | 'cleanup'; percent: number; sent: number; total: number } | null;
};

const pad = (n: number): string => String(n).padStart(2, '0');
const kb = (bytes: number): string => `${Math.max(1, Math.round(bytes / 1024))} ك.ب`;
export const localStamp = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
const dayOf = (d: Date): string => localStamp(d).slice(0, 10);
const dateFromName = (n: string): Date | null => { const m = CLOUD_NAME.exec(n); return m ? new Date(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!) : null; };

/** Which of OUR (platform=pc) files to delete: keep newest per day for 7 days, newest per week for the 4 weeks before, and at most 40 in all. */
export function filesToDelete(files: CloudFile[], now: Date): CloudFile[] {
  const mine = files.filter((f) => f.appProperties.app === CLOUD_PROPS.app && f.appProperties.platform === 'pc' && CLOUD_NAME.test(f.name))
    .sort((a, b) => b.name.localeCompare(a.name));
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const keep = new Set<string>(); const seen = new Set<string>();
  for (const f of mine) {
    const d = dateFromName(f.name)!;
    const ageDays = Math.floor((startToday - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / DAY);
    let bucket: string | null = null;
    if (ageDays < 7) bucket = `d${dayOf(d)}`;
    else if (ageDays < 7 + 28) bucket = `w${Math.floor((ageDays - 7) / 7)}`;
    if (bucket && !seen.has(bucket)) { seen.add(bucket); keep.add(f.id); }
  }
  let kept = mine.filter((f) => keep.has(f.id));
  if (kept.length > MAX_FILES) { for (const f of kept.slice(MAX_FILES)) keep.delete(f.id); kept = kept.slice(0, MAX_FILES); }
  return mine.filter((f) => !keep.has(f.id));
}

export class CloudBackupService {
  private connecting = false; private running = false; private timer: NodeJS.Timeout | null = null;
  private count: number | null = null;
  constructor(private readonly db: Db, private readonly o: CloudBackupOptions) {}
  private now(): Date { return this.o.now?.() ?? new Date(); }
  private log(level: string, m: string, e?: Record<string, string | number>): void { try { this.o.log?.(level, m, e); } catch { /* ignore */ } }

  private load(): State { try { return JSON.parse(fs.readFileSync(this.o.stateFile, 'utf8')) as State; } catch { return {}; } }
  private save(s: State): void {
    fs.mkdirSync(path.dirname(this.o.stateFile), { recursive: true });
    const tmp = `${this.o.stateFile}.tmp`; fs.writeFileSync(tmp, JSON.stringify(s)); fs.renameSync(tmp, this.o.stateFile);
  }
  private patch(p: Partial<State>): State { const s = { ...this.load(), ...p }; this.save(s); return s; }
  private token(s: State): string { return this.o.seal.dec(s.refreshTokenEnc as string); }
  private progress: CloudStatus['progress'] = null;
  private progressAt = 0;
  private listing = false;                      // refreshing the Android list (a backup run keeps the progress for itself)
  /**
   * One place that updates the card's numbers: never above 99 until the step really ends, never backwards inside a step, and at most
   * about 4 updates a second (the first and the last of a step always pass).
   */
  private report(phase: 'uploading' | 'downloading' | 'listing', p: UploadProgress): void {
    if (!(p.total > 0)) return;
    const sent = Math.max(0, Math.min(p.sent, p.total));
    const percent = Math.min(99, Math.floor((sent / p.total) * 100));
    const cur = this.progress;
    const same = cur && cur.phase === phase;
    if (same && (sent < cur.sent || percent < cur.percent)) return;                                  // never backwards
    const now = Date.now();
    if (same && sent < p.total && now - this.progressAt < 250 && percent < 99) return;                // throttled
    this.progressAt = now;
    this.progress = { phase, percent, sent, total: p.total };
  }

  status(): CloudStatus {
    const s = this.load();
    const linked = !!s.refreshTokenEnc;
    return {
      state: this.connecting ? 'connecting' : !linked ? 'disconnected' : s.needsReauth ? 'needs_reauth' : 'connected', busy: this.running,
      lastBackupAt: s.lastBackupAt ?? null, lastBytes: s.lastBytes ?? null, count: this.count, lastError: s.lastError ? { code: s.lastError.code, message: s.lastError.message } : null,
      progress: this.running || this.listing ? this.progress : null,
    };
  }

  /** A Windows notification for a manual backup only: the owner asked for it and should see how it ended. */
  private notice(n: CloudNotice): void { try { this.o.onNotice?.(n); } catch { /* ignore */ } }

  private fail(e: unknown, step: string): CloudError {
    let ce: CloudError;
    if (e instanceof CloudError) ce = e;
    else {   // an unexpected error: show only its type/code (ENOENT, Error ...), never its text, which could hold paths or data
      const raw = (e as { code?: unknown } | null)?.code; const tag = String(typeof raw === 'string' ? raw : (e as Error | null)?.name ?? 'unknown').replace(/[^\w]/g, '').slice(0, 30);
      ce = cloudError(`internal_${step}`, tag);
    }
    this.log('ERROR', `cloud backup: ${step} failed`, { code: ce.code });
    return ce;
  }

  /** Starts linking (returns at once; the owner finishes in the browser; the card polls status()). The 4-digit code protects the files on Drive. */
  connect(password: string): void {
    if (this.connecting) throw new AppError('CONFLICT', 'الربط شغّال الآن، كمّل في المتصفح', 409);
    if (!/^\d{4}$/.test(password)) throw new AppError('VALIDATION_ERROR', 'الرمز يجب أن يكون 4 أرقام', 422);
    if (!this.o.seal.available()) throw new AppError('VALIDATION_ERROR', cloudText('seal_unavailable'), 422);
    this.connecting = true;
    this.patch({ lastError: undefined });
    void (async () => {
      try {
        const refresh = await this.o.drive.authorize();
        await this.o.drive.list(refresh);      // proves the Drive API is on and the scope works BEFORE we call it connected
        this.patch({ refreshTokenEnc: this.o.seal.enc(refresh), passwordEnc: this.o.seal.enc(password), connectedAt: this.now().toISOString(), needsReauth: false, lastError: undefined, failures: 0, nextAttemptAt: undefined });
        this.log('INFO', 'cloud backup: linked');
        this.connecting = false;
        void this.runNow(true, true).catch(() => { /* recorded in lastError */ });
      } catch (e) {
        this.connecting = false;
        const ce = this.fail(e, 'connect');
        this.patch({ lastError: { code: ce.code, message: ce.message, at: this.now().toISOString() } });
      }
    })();
  }

  async disconnect(): Promise<void> {
    const s = this.load();
    if (s.refreshTokenEnc) { try { await this.o.drive.revoke(this.token(s)); } catch { /* offline is fine */ } }
    this.save({});
    this.count = null;
    this.log('INFO', 'cloud backup: unlinked');
  }

  /** One backup now. `force` skips the "only if the data changed" check (the owner pressed the button). `manual` = the owner asked for it now. */
  async runNow(force: boolean, manual = false): Promise<void> {
    const s0 = this.load();
    if (!s0.refreshTokenEnc || !s0.passwordEnc) throw new AppError('CONFLICT', 'حساب Google غير مربوط', 409);
    if (this.running) return;
    this.running = true;
    this.progress = { phase: 'packing', percent: 0, sent: 0, total: 0 };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-cloud-'));
    try {
      const refresh = this.token(s0); const password = this.o.seal.dec(s0.passwordEnc);
      const now = this.now();
      const name = `pc-backup-${localStamp(now)}.msbak`;
      const out = path.join(dir, name);
      this.db.pragma('wal_checkpoint(TRUNCATE)');
      const header = writeBackup({ dbPath: this.o.dbPath, outPath: out, key: this.o.key, password, now });
      if (!force && header.dbSha256 === s0.lastDbSha) {
        this.patch({ lastSuccessDay: dayOf(now), failures: 0, nextAttemptAt: undefined, lastError: undefined });   // nothing changed: nothing to upload
        return;
      }
      const bytes = fs.statSync(out).size;
      this.progress = { phase: 'uploading', percent: 0, sent: 0, total: bytes };
      await this.o.drive.upload(refresh, name, out, { ...CLOUD_PROPS }, (p: UploadProgress) => this.report('uploading', p));
      this.progress = { phase: 'cleanup', percent: 100, sent: bytes, total: bytes };
      this.patch({ lastBackupAt: now.toISOString(), lastBytes: bytes, lastDbSha: header.dbSha256, lastSuccessDay: dayOf(now), failures: 0, nextAttemptAt: undefined, lastError: undefined, needsReauth: false });
      if (manual) this.notice({ kind: 'success', message: `تم رفع نسخة احتياطية على Google Drive (${kb(bytes)})` });
      try {
        const files = await this.o.drive.list(refresh);
        for (const f of filesToDelete(files, now)) await this.o.drive.remove(refresh, f.id);
        this.count = filesToDelete(files, now).length === 0 ? files.length : files.length - filesToDelete(files, now).length;
      } catch (e) { this.fail(e, 'retention'); }
    } catch (e) {
      const ce = this.fail(e, 'backup');
      const s = this.load(); const failures = (s.failures ?? 0) + 1;
      const wait = RETRY_MINUTES[Math.min(failures - 1, RETRY_MINUTES.length - 1)]!;
      const revoked = ce.code === 'invalid_grant';
      const patch: Partial<State> = { failures, nextAttemptAt: new Date(this.now().getTime() + wait * 60_000).toISOString(), lastError: { code: ce.code, message: ce.message, at: this.now().toISOString() }, ...(revoked ? { needsReauth: true } : {}) };
      const today = dayOf(this.now());
      if (s.lastNoticeDay !== today) { patch.lastNoticeDay = today; try { this.o.onFailureNotice?.(ce.message); } catch { /* ignore */ } }
      this.patch(patch);
      if (manual) this.notice({ kind: 'failure', message: `فشل النسخ الاحتياطي على Google Drive: ${ce.message}` });
      throw ce;
    } finally { this.running = false; this.progress = null; fs.rmSync(dir, { recursive: true, force: true }); }
  }

  /** Called every minute: one automatic backup per day, retrying 15 / 30 / 60 minutes after a failure. */
  async tick(): Promise<void> {
    const s = this.load();
    if (!s.refreshTokenEnc || s.needsReauth || this.running || this.connecting) return;
    const now = this.now();
    if (s.lastSuccessDay === dayOf(now)) return;
    if (s.nextAttemptAt && now.getTime() < Date.parse(s.nextAttemptAt)) return;
    try { await this.runNow(false); } catch { /* already recorded */ }
  }
  get onRestoreStaged(): (() => void) | undefined { return this.o.onRestoreStaged; }

  /** The Android backups in the owner's hidden Drive folder. Header read only (64 KiB): the version shown is a hint. */
  async listAndroid(): Promise<AndroidBackup[]> {
    const s = this.load();
    if (!s.refreshTokenEnc) throw new AppError('CONFLICT', 'حساب Google غير مربوط', 409);
    const download = this.o.drive.download?.bind(this.o.drive);
    if (!download) throw new AppError('INTERNAL_ERROR', cloudText('no_download'), 503);
    const refresh = this.token(s);
    const track = !this.running;                                                         // never touch a running backup's numbers
    if (track) { this.listing = true; this.progress = { phase: 'listing', percent: 0, sent: 0, total: 0 }; }
    try {
      let files: CloudFile[];
      try { files = await this.o.drive.list(refresh); } catch (e) { throw this.fail(e, 'android-list'); }
      const mine = files.filter((f) => f.appProperties.platform === ANDROID_PROPS.platform
        && f.appProperties.format === ANDROID_PROPS.format && ANDROID_BACKUP_NAME.test(f.name));
      const steps = mine.length + 1;                                                      // the Drive listing is step 1, then one header per file
      if (track) this.report('listing', { sent: 1, total: steps });
      const rows: Array<Omit<AndroidBackup, 'newest'> & { driveTime: string }> = [];
      let done = 1;
      for (const f of mine) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-head-'));
        const tmp = path.join(dir, 'header.msbak');
        let schemaVersion: number | null = null; let made = f.createdTime;
        try {
          await download(refresh, f.id, tmp, { start: 0, end: HEADER_BYTES - 1 });
          const { header } = readBackupHeader(tmp);
          schemaVersion = header.v === 2 ? header.schemaVersion ?? null : null;
          if (Number.isFinite(Date.parse(header.createdAt))) made = header.createdAt;   // when the PHONE made the backup (not when it was uploaded)
        } catch { /* the file still shows in the list; a restore explains what is wrong with it */ }
        finally { fs.rmSync(dir, { recursive: true, force: true }); }
        rows.push({ id: f.id, name: f.name, createdAt: made, bytes: f.size, schemaVersion, driveTime: f.createdTime });
        done++; if (track) this.report('listing', { sent: done, total: steps });
      }
      return markNewest(rows);
    } finally { if (track) { this.listing = false; this.progress = null; } }
  }

  /**
   * Restores one Android backup from Drive: download it, check it exactly like a local backup (PIN, integrity, schema) and stage
   * it. The running database is not touched; the card then restarts the program and the swap happens before the database opens.
   * Android files are only ever read here: nothing on Drive is deleted or overwritten.
   */
  async restoreAndroid(id: string, pin: string): Promise<{ staged: true; name: string }> {
    const s = this.load();
    if (!s.refreshTokenEnc) throw new AppError('CONFLICT', 'حساب Google غير مربوط', 409);
    if (this.running) throw new AppError('CONFLICT', 'في نسخة شغّالة على Drive الآن. استنى تخلص وجرّب تاني.', 409);
    if (!this.o.sealKey || !this.o.onRestoreStaged) throw new AppError('INTERNAL_ERROR', 'الاسترجاع غير متاح في هذا الوضع', 503);
    const download = this.o.drive.download?.bind(this.o.drive);
    if (!download) throw new AppError('INTERNAL_ERROR', cloudText('no_download'), 503);
    const refresh = this.token(s);
    let files: CloudFile[];
    try { files = await this.o.drive.list(refresh); } catch (e) { throw this.fail(e, 'android-list'); }
    const file = files.find((f) => f.id === id);
    if (!file || file.appProperties.platform !== ANDROID_PROPS.platform || !ANDROID_BACKUP_NAME.test(file.name)) {
      throw new AppError('NOT_FOUND', 'النسخة غير موجودة على Drive', 404);
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-android-'));
    const tmp = path.join(dir, file.name);
    this.running = true; this.progress = { phase: 'downloading', percent: 0, sent: 0, total: file.size };
    try {
      try { await download(refresh, id, tmp, undefined, (p: UploadProgress) => this.report('downloading', p)); } catch (e) { throw this.fail(e, 'android-download'); }
      this.progress = { phase: 'verifying', percent: 100, sent: file.size, total: file.size };
      stageRestore({
        dataDir: path.dirname(this.o.dbPath), backupFile: tmp, password: pin, sourceName: file.name, sealKey: this.o.sealKey, localDb: this.db,
        ...(this.o.migrationsDir ? { migrationsDir: this.o.migrationsDir } : {}),
      });
      return { staged: true, name: file.name };
    } finally { this.running = false; this.progress = null; fs.rmSync(dir, { recursive: true, force: true }); }
  }

  start(): void { if (!this.timer) { this.timer = setInterval(() => { void this.tick(); }, 60_000); this.timer.unref?.(); setTimeout(() => { void this.tick(); }, 30_000).unref?.(); } }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
}

/**
 * Newest first, and flag the newest one. "Newest" = when the backup was MADE: the phone's own header time (UTC), else Drive's creation time
 * (upload time, a little later) when the header could not be read. Equal times are broken by Drive's time, then by the file name.
 * A time that cannot be read at all (not a date) sorts last.
 */
export function markNewest(rows: Array<Omit<AndroidBackup, 'newest'> & { driveTime: string }>): AndroidBackup[] {
  const t = (v: string): number => { const n = Date.parse(v); return Number.isFinite(n) ? n : -Infinity; };
  const sorted = [...rows].sort((a, b) => t(b.createdAt) - t(a.createdAt) || t(b.driveTime) - t(a.driveTime) || b.name.localeCompare(a.name));
  return sorted.map(({ driveTime: _d, ...r }, i) => ({ ...r, newest: i === 0 && t(r.createdAt) > -Infinity }));
}
