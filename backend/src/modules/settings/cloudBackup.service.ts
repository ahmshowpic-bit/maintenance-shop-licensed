import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Db } from '../../core/database/connection';
import type { SettingsRepository } from '../../core/database/coreRepositories';
import { AppError } from '../../core/errors';
import { writeBackup } from './backupFormat';

/**
 * Automatic Google Drive backup (Windows). Files go to the hidden appDataFolder of this app (scope drive.appdata): the user's own
 * Drive files are never visible to the program. Format = the existing .msbak v1, unchanged.
 *  - once a day, only if something changed since the last good backup;
 *  - on failure retry after 15 min, then 30 min, then hourly; the user is told about a failure at most once a day;
 *  - the link (refresh token) stays until the owner presses "disconnect"; if Google revokes it, state becomes needs_reauth
 *    and the owner is asked to consent again (nothing is disconnected by us).
 */

export const APP_PROPS = { app: 'fixmanager', platform: 'pc', format: 'msbak-v1' } as const;
export const MAX_FILES = 40;
export const DAILY_DAYS = 7;
export const WEEKLY_WEEKS = 4;
export const RETRY_MINUTES = [15, 30, 60];          // then 60 for every further attempt
export const DAY_MS = 86_400_000;

export interface DriveFile { id: string; name: string; createdTime?: string; appProperties?: Record<string, string> }

/** Everything the backup needs from Google. Implemented in electron/gdrive.ts, faked in tests. */
export interface DrivePort {
  /** false when this build has no Google client secret (build step missing): the feature stays off. */
  readonly configured: boolean;
  isConnected(): boolean;
  /** Opens the browser for consent and stores the refresh token. */
  connect(): Promise<void>;
  /** Revokes the token at Google and forgets it locally. */
  disconnect(): Promise<void>;
  list(): Promise<DriveFile[]>;
  upload(name: string, filePath: string, props: Record<string, string>): Promise<DriveFile>;
  remove(id: string): Promise<void>;
}
/** Google refused the stored authorisation (revoked / expired): the owner must consent again. */
export class AuthRevokedError extends Error { constructor(msg = 'Google authorisation was revoked') { super(msg); this.name = 'AuthRevokedError'; } }

/** Secrets live OUTSIDE the database (and therefore outside every backup): DPAPI-sealed in electron/cloud-secrets.ts. */
export interface CloudSecrets { get(k: 'pin'): string | undefined; set(k: 'pin', v: string): void; clear(): void }

export type CloudState = 'off' | 'connected' | 'needs_reauth';
export interface CloudStatus {
  available: boolean; state: CloudState; lastSuccessAt: string | null; lastError: string | null; nextAttemptAt: string | null; changesPending: boolean; running: boolean;
}

const K = { state: 'cloud_state', ok: 'cloud_last_success_at', err: 'cloud_last_error', next: 'cloud_next_attempt_at', fails: 'cloud_fail_count', notice: 'cloud_last_notice_at' } as const;
const pad = (n: number): string => String(n).padStart(2, '0');
export const cloudFileName = (d: Date): string =>
  `pc-backup-${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}-${pad(d.getUTCMinutes())}-${pad(d.getUTCSeconds())}.msbak`;
const NAME_RE = /^pc-backup-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})\.msbak$/;
export function fileTime(f: Pick<DriveFile, 'name' | 'createdTime'>): number | null {
  const m = NAME_RE.exec(f.name);
  if (m) return Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!);
  const t = f.createdTime ? Date.parse(f.createdTime) : NaN;
  return Number.isFinite(t) ? t : null;
}

/** 4 digits (same as the local backups and the Android app) or, optionally, a longer passphrase of 8 to 64 characters. */
export const validPassphrase = (p: unknown): p is string => typeof p === 'string' && (/^\d{4}$/.test(p) || (p.length >= 8 && p.length <= 64));

/**
 * Which Drive files to delete. Pure. Only files of THIS platform are looked at (other platforms are never touched).
 * Keep: the newest file of each of the last 7 days, plus the newest of each of the 4 weeks before that; then at most 40 (oldest go first).
 */
export function selectForDeletion(files: DriveFile[], now: number, keepId?: string): string[] {
  const mine = files.filter((f) => f.appProperties?.app === APP_PROPS.app && f.appProperties?.platform === APP_PROPS.platform);
  const dated = mine.map((f) => ({ f, t: fileTime(f) })).filter((x): x is { f: DriveFile; t: number } => x.t !== null)
    .sort((a, b) => b.t - a.t);                                    // newest first
  const keep = new Map<string, string>();                          // bucket -> id of the newest file in it
  for (const { f, t } of dated) {
    const age = Math.max(0, Math.floor((now - t) / DAY_MS));
    let bucket: string | null = null;
    if (age < DAILY_DAYS) bucket = `d${age}`;
    else if (age < DAILY_DAYS + 7 * WEEKLY_WEEKS) bucket = `w${Math.floor((age - DAILY_DAYS) / 7)}`;
    if (bucket && !keep.has(bucket)) keep.set(bucket, f.id);
  }
  const kept = new Set(keep.values());
  if (keepId) kept.add(keepId);
  let survivors = dated.filter((x) => kept.has(x.f.id));          // still newest first
  while (survivors.length > MAX_FILES) { const last = survivors[survivors.length - 1]!; if (last.f.id === keepId) break; survivors = survivors.slice(0, -1); kept.delete(last.f.id); }
  return dated.filter((x) => !kept.has(x.f.id)).map((x) => x.f.id);
}

export interface CloudBackupOptions {
  db: Db; settings: SettingsRepository; drive: DrivePort; secrets: CloudSecrets;
  dbPath: string; key: Buffer; tmpDir?: string;
  notify?: (message: string) => void;
  now?: () => number;
}

export class CloudBackupService {
  private dirty = false;
  private changeSeq = 0;
  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private readonly now: () => number;

  constructor(private readonly o: CloudBackupOptions) { this.now = o.now ?? Date.now; }

  // ---------- lifecycle ----------
  /** Call once after the database is open. `tickMs` = how often to check whether a backup is due. */
  start(tickMs = 5 * 60_000): void {
    const last = this.o.settings.get(K.ok);
    let mtime = 0; try { mtime = fs.statSync(this.o.dbPath).mtimeMs; } catch { /* ignore */ }
    this.dirty = !last || mtime > Date.parse(last);                 // changed while the program was closed
    this.timer = setInterval(() => { void this.tick(); }, tickMs); this.timer.unref?.();
    setTimeout(() => { void this.tick(); }, 30_000).unref?.();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }

  /** Called after every successful write request. Cheap: memory only. */
  markDirty(): void { this.dirty = true; this.changeSeq++; }

  // ---------- state ----------
  private state(): CloudState {
    const s = this.o.settings.get(K.state);
    return s === 'connected' || s === 'needs_reauth' ? s : 'off';
  }
  status(): CloudStatus {
    return {
      available: this.o.drive.configured, state: this.state(),
      lastSuccessAt: this.o.settings.get(K.ok) ?? null, lastError: this.o.settings.get(K.err) || null,
      nextAttemptAt: this.o.settings.get(K.next) || null, changesPending: this.dirty, running: this.running,
    };
  }

  // ---------- connect / disconnect ----------
  async connect(passphrase?: unknown): Promise<CloudStatus> {
    if (!this.o.drive.configured) throw new AppError('CONFLICT', 'النسخ على Google Drive غير مفعّل في هذا الإصدار', 409);
    if (passphrase !== undefined) {
      if (!validPassphrase(passphrase)) throw new AppError('VALIDATION_ERROR', 'الرمز: 4 أرقام، أو عبارة من 8 إلى 64 حرفاً', 422);
      this.o.secrets.set('pin', passphrase);
    } else if (!this.o.secrets.get('pin')) {
      throw new AppError('VALIDATION_ERROR', 'الرمز مطلوب عند أول ربط', 422);
    }
    await this.o.drive.connect();                                   // browser consent; throws if cancelled
    this.o.settings.set(K.state, 'connected'); this.o.settings.set(K.err, ''); this.o.settings.set(K.fails, '0'); this.o.settings.set(K.next, '');
    this.dirty = true; this.changeSeq++;
    void this.run();                                                // first backup right away
    return this.status();
  }

  async disconnect(): Promise<CloudStatus> {
    try { await this.o.drive.disconnect(); } finally {
      this.o.secrets.clear();
      for (const k of Object.values(K)) this.o.settings.set(k, '');
      this.o.settings.set(K.state, 'off');
    }
    return this.status();
  }

  // ---------- scheduling ----------
  /** Runs a backup if one is due. Safe to call often. */
  async tick(): Promise<void> {
    if (this.running || this.state() !== 'connected' || !this.dirty) return;
    const now = this.now();
    const last = this.o.settings.get(K.ok);
    if (last && now - Date.parse(last) < DAY_MS) return;            // at most one a day
    const next = this.o.settings.get(K.next);
    if (next && now < Date.parse(next)) return;                     // waiting out a retry delay
    await this.run();
  }

  /** One backup attempt now (also the "back up now" button). Never throws: failures are recorded and scheduled for retry. */
  async run(): Promise<CloudStatus> {
    if (this.running || this.state() !== 'connected') return this.status();
    const pin = this.o.secrets.get('pin');
    if (!pin) { this.fail(new Error('الرمز غير محفوظ. اربط الحساب من جديد.'), true); return this.status(); }
    this.running = true;
    const seq = this.changeSeq;
    const when = new Date(this.now());
    const name = cloudFileName(when);
    const out = path.join(this.o.tmpDir ?? os.tmpdir(), name);
    try {
      this.o.db.pragma('wal_checkpoint(TRUNCATE)');
      writeBackup({ dbPath: this.o.dbPath, outPath: out, key: this.o.key, password: pin, now: when });
      const uploaded = await this.o.drive.upload(name, out, { ...APP_PROPS });
      this.o.settings.set(K.ok, when.toISOString()); this.o.settings.set(K.err, ''); this.o.settings.set(K.fails, '0'); this.o.settings.set(K.next, '');
      if (this.changeSeq === seq) this.dirty = false;                // changes made during the upload stay pending
      await this.prune(uploaded.id).catch(() => { /* keeping extra files is harmless; try again next time */ });
    } catch (e) {
      this.fail(e, e instanceof AuthRevokedError);
    } finally {
      fs.rmSync(out, { force: true }); fs.rmSync(`${out}.tmp`, { force: true });
      this.running = false;
    }
    return this.status();
  }

  private async prune(keepId: string): Promise<void> {
    const del = selectForDeletion(await this.o.drive.list(), this.now(), keepId);
    for (const id of del) await this.o.drive.remove(id);
  }

  private fail(e: unknown, reauth: boolean): void {
    const msg = e instanceof Error ? e.message : String(e);
    this.o.settings.set(K.err, msg.slice(0, 300));
    if (reauth) { this.o.settings.set(K.state, 'needs_reauth'); this.o.settings.set(K.next, ''); }
    else {
      const n = Number(this.o.settings.get(K.fails) ?? '0') + 1;
      this.o.settings.set(K.fails, String(n));
      const delay = RETRY_MINUTES[Math.min(n - 1, RETRY_MINUTES.length - 1)]!;
      this.o.settings.set(K.next, new Date(this.now() + delay * 60_000).toISOString());
    }
    const lastNotice = this.o.settings.get(K.notice);
    if (!lastNotice || this.now() - Date.parse(lastNotice) >= DAY_MS) {          // one failure notice per day
      this.o.settings.set(K.notice, new Date(this.now()).toISOString());
      this.o.notify?.(reauth ? 'النسخ على Google Drive متوقف: لازم تربط الحساب من جديد.' : 'تعذّر رفع النسخة الاحتياطية على Google Drive. هيحاول تاني تلقائياً.');
    }
  }
}
