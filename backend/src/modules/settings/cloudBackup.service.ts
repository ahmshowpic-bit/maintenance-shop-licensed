import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Db } from '../../core/database/connection';
import type { KeyringRecord } from '../../core/database/keyManager';
import { stageRestore } from '../../core/database/restore';
import { AppError } from '../../core/errors';
import { ANDROID_BACKUP_NAME, plainArabicDigits, readBackupHeader, sweepBackupParts, writeBackupV3, type BackupHeader } from './backupFormat';
import { slimBackupCopy } from '../../core/database/backupSlim';
import { CloudError, cloudError, cloudText, type CloudDrive, type CloudFile, type UploadProgress } from './cloudDrive';
import { backupDayOf, decideDailyBackup, emptyBackupCoordination, type BackupCoordinationState } from '../../../../shared/backupCoordination';
import { dataSignature } from './dataSignature';
/** The gate that decides whether a copy is needed, in its own module so the packing worker can run it too. */
export { dataSignature };

export const CLOUD_NAME = /^pc-backup-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})\.msbak$/;
export const CLOUD_PROPS = { app: 'fixmanager', platform: 'pc', format: 'msbak-v1' } as const;
/** The container this copy actually is: v3 is the compressed one, and the file must say so on Drive as it does on the phone. */
export const cloudFormatOf = (v: number): string => (v === 3 ? 'msbak-v3' : 'msbak-v1');
export const RETRY_MINUTES = [15, 30, 60];
/**
 * Failures a retry cannot change: the build has no Google client secret, Google disabled the Drive API for the project, the
grant lacks the scope, Drive is full, the database itself failed its own check. The automatic copy stops and the card says
what to do, instead of repeating the same attempt every hour forever. One quiet probe a day is still made, so the state
heals by itself the moment the cause is gone (space freed, app updated) — see tick(). Everything not listed here is worth
another attempt (a dropped line, a timeout, a Drive session Google forgot) and keeps its 15/30/60 minute marker.
 */
export const PERMANENT_FAILURES: ReadonlySet<string> = new Set([
  'no_secret', 'secret_is_client_id', 'invalid_client', 'redirect_uri_mismatch', 'no_refresh_token', 'seal_unavailable',
  'insufficient_scope', 'db_check_failed', 'no_download',
]);
export const isPermanentFailure = (code: string): boolean => PERMANENT_FAILURES.has(code);
/** How long a stopped automatic copy waits before one quiet probe of the same failure. */
export const STOPPED_RETRY_MS = 24 * 3_600_000;
/**
 * How often the automatic backup may compare the data while today's copy is still due. The comparison is cheap and
 * read-only; the UPLOAD is what the daily gate limits (see tick()).
 *
 * The daily rule, exactly: at most ONE successful automatic upload per local calendar day, and only when the shop's
 * data changed since the last uploaded copy. A manual backup («انسخ الآن», the first copy right after linking, or the
 * first copy right after choosing the backup code) can be made at any time and is never blocked by the gate; a
 * successful manual copy also satisfies that day, so the automatic one does not repeat it later the same day. If the
 * program was closed when a day's copy became due, the next launch catches up: the first check is armed by the window's own
 * signal and never comes earlier than a minute into the run (FIRST_CHECK_MS, windowReady()). A failed automatic attempt does
 * NOT close the day: it retries after 15 / 30 / 60 minutes until one copy
 * succeeds, and that single success closes the day — retries can never turn into several successful uploads a day.
 * Drive is a backup only here: nothing in this service reads or writes sync packets.
 */
export const CHECK_MINUTES = 15;
/**
 * The earliest moment the first automatic check of a run may start. It used to be ten seconds, blind, which fired while the
 * screens were still opening the database and drawing their first lists: the check then competed with them for the same file
 * on the same thread. A minute in, the program is settled — the window has loaded, the lists have been drawn, the sync has
 * had its first turn — and the copy runs behind him instead of in front of him.
 */
export const FIRST_CHECK_MS = 60_000;
/**
 * Windows backups kept on Drive: exactly one. His instruction: a daily copy that replaces the previous one, so Drive never
 * accumulates a history he did not ask for. The upload is verified before anything is deleted, so the old copy is only
 * removed once the new one is on Drive with the right size and a readable header.
 * Android files are never deleted by this program.
 */
export const KEEP_PC = 1;
/** The Drive card lists the newest two of each kind. */
const SHOW_PER_LIST = 2;

export interface CloudSeal { available(): boolean; enc(plain: string): string; dec(sealed: string): string }
/** One Windows notification: a manual backup says when it worked and when it failed; an automatic one only when it failed. */
export interface CloudNotice { kind: 'success' | 'failure'; message: string }
export interface CloudBackupOptions {
  dbPath: string; key: Buffer; stateFile: string; seal: CloudSeal; drive: CloudDrive;
  /** Non-secret diagnostics only. */
  log?: (level: string, message: string, extra?: Record<string, string | number>) => void;
  /** Called with the id_token from the SAME Google consent: the queue signs in with it, so one screen turns both on. */
  onSignedIn?: (idToken: string) => Promise<void>;
  /** Called when the link is dropped: the same consent signed the queue in, so that session goes with it. */
  onDisconnected?: () => void;
  /** Called at most once per day when automatic backups keep failing. */
  onFailureNotice?: (message: string) => void;
  /** Called after a MANUAL backup (the button, or the first one right after linking): success or failure. */
  onNotice?: (n: CloudNotice) => void;
  /**
   * Called when a running copy ends, however it ended. The window may be closed under a copy (see electron/backgroundMode.ts):
   * the program stays alive in the tray until this fires, then quits — so a copy that was started always finishes first.
   */
  onIdle?: () => void;
  /** Restoring an Android backup from Drive: seal the phone backup's key for THIS Windows user and restart after staging. */
  sealKey?: (key: Buffer) => KeyringRecord;
  onRestoreStaged?: () => void;
  /** The shipped migrations folder: the backup's schema_migrations is compared with it before a restore is staged. */
  migrationsDir?: string;
  /** License backup entitlement (the real program): false stops automatic AND manual cloud backups. Absent = allowed (tests/dev). */
  backupAllowed?: () => boolean;
  /**
   * Packs the copy (verify the database, then write the encrypted file) somewhere other than the thread that serves the
   * screens: in the program that is a worker thread. Absent = packed inline, which is right for tests and headless runs.
   */
  packBackup?: (a: { dbPath: string; outPath: string; key: Buffer; password: string; now: Date }) => Promise<{ header: BackupHeader; bytes: number; checkpoint?: string }>;
  /**
   * Reads the shop's data fingerprint somewhere other than the thread that serves the screens (the packing worker does it).
   * The fingerprint is the gate that decides whether a copy is needed at all, so a failure here is never «no change»: the
   * service falls back to reading it inline, exactly as it always did. Absent = inline.
   */
  dataSignature?: () => Promise<string>;
  /**
   * How long into the run the first automatic check may start (default FIRST_CHECK_MS). Only for tests: the program never
   * sets it. The check itself is armed by the window's own signal, never by a blind timer — see windowReady().
   */
  firstCheckMs?: number;
  now?: () => Date;
}

/** One backup the Android app left in the same hidden Drive folder. */
export interface AndroidBackup { id: string; name: string; createdAt: string; bytes: number; schemaVersion: number | null; newest: boolean }
/** What the card shows: each kind newest first (two at most), plus how many of that kind are on Drive. */
export interface DriveBackups { windows: AndroidBackup[]; android: AndroidBackup[]; windowsCount: number; androidCount: number }
const ANDROID_PROPS = { platform: 'android', format: 'msbak-v2' } as const;
/** Only the first bytes of a file are fetched to read its header (the header is a few hundred bytes). */
const HEADER_BYTES = 64 * 1024;
interface State {
  refreshTokenEnc?: string; passwordEnc?: string; connectedAt?: string; needsReauth?: boolean; needsReauthAt?: string; needsReauthEvidence?: string; tokenRenewedAt?: string;
  lastBackupAt?: string; lastBytes?: number; lastDbSha?: string; /** Cheap change signal at the last comparison (see changeSignal): the full fingerprint is only read when it moved. */ lastSignal?: string; /** Fingerprint of the shop's DATA at the last upload (see dataSignature): bookkeeping writes do not change it. */ lastDataSig?: string; lastError?: { code: string; message: string; at: string };
  /** A copy that was packed and not finished uploading: its file and its Drive session are kept, so the next attempt resumes. */
  pending?: { name: string; bytes: number; dataSig: string; at: string };
  failures?: number; /** Drive file ids whose upload failed the size/header check: never listed, counted or deleted. */ badIds?: string[]; nextAttemptAt?: string; lastNoticeDay?: string; lastSuccessDay?: string; /** When the data was last compared (skip or upload): the automatic check waits CHECK_MINUTES between comparisons. */ lastCheckAt?: string;
  /** Set by a failure a retry cannot change (PERMANENT_FAILURES): automatic copies stop until he acts or a day passes. */
  stopped?: { code: string; message: string; at: string };
}
export type CloudStatus = {
  state: 'disconnected' | 'connecting' | 'connected' | 'needs_reauth'; busy: boolean;
  /** True when the 4-digit backup code is saved. A linked account without it (the sign-in path) cannot back up yet: the card asks for the code instead of showing a dead «انسخ الآن» button. The code itself never leaves the server. */
  hasBackupPassword: boolean;
  lastBackupAt: string | null; lastBytes: number | null; count: number | null; androidCount: number | null; lastError: { code: string; message: string } | null;
  /** The automatic copy has stopped on a failure a retry cannot change; the card says why and what to do. */
  stopped: { code: string; message: string; at: string } | null;
  /** Live progress of the running backup (null when nothing is running). */
  progress: { phase: 'packing' | 'uploading' | 'downloading' | 'verifying' | 'listing' | 'checking' | 'cleanup'; percent: number; sent: number; total: number } | null;
  /** who claimed/finished today's one copy, and whether the phone is present */
  backupCoordination: BackupCoordinationState; peerOnline: boolean | null; needsReauthAt: string | null; needsReauthEvidence: string | null; tokenRenewedAt: string | null;
};

/**
 * Codes that mean the stored Google link can never work again, so the card must ask for a fresh consent instead of showing
 * «متصل» with a stale date. `invalid_grant` is a revoked or expired token; `invalid_client` and `unauthorized_client` are
 * Google refusing the client itself (a deleted or replaced OAuth client), which a retry can never fix — the app answered
 * `token_401` for the latter, because Google returns `unauthorized_client` on a refresh the client may not perform.
 */
/** Only a dead refresh grant asks the owner to re-link. invalid_client/unauthorized_client are app-config faults and token_401 is transient: neither is his session expiring. */
export const RELINK_CODES: ReadonlySet<string> = new Set(['invalid_grant']);

const pad = (n: number): string => String(n).padStart(2, '0');
const kb = (bytes: number): string => `${Math.max(1, Math.round(bytes / 1024))} ك.ب`;
export const localStamp = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
const dayOf = (d: Date): string => localStamp(d).slice(0, 10);
/** The backup code is exactly 4 digits. Arabic digits (٠١٢٣) are accepted and stored in their plain form, so the code that encrypts a copy is the same one a restore accepts. */
const normalizeCode = (code: string): string => plainArabicDigits(code);
const dateFromName = (n: string): Date | null => { const m = CLOUD_NAME.exec(n); return m ? new Date(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!) : null; };

/** Our Windows files on Drive (app=fixmanager, platform=pc, our name), without the ones that failed the upload check. */
export function pcFiles(files: CloudFile[], bad: ReadonlySet<string> = new Set()): CloudFile[] {
  return files.filter((f) => f.appProperties.app === CLOUD_PROPS.app && f.appProperties.platform === 'pc' && CLOUD_NAME.test(f.name) && !bad.has(f.id));
}
const timeOf = (f: CloudFile): number => { const t = Date.parse(f.createdTime); if (Number.isFinite(t)) return t; return dateFromName(f.name)?.getTime() ?? 0; };

/**
 * Which files to delete after a VERIFIED upload: every one of our Windows (platform=pc) files except the newest KEEP_PC (one). Nothing else is ever returned,
 * so an Android file (or any file that is not ours) can never be deleted here. Newest = Drive's creation time, then the name stamp.
 */
export function filesToDelete(files: CloudFile[], _now: Date, bad: ReadonlySet<string> = new Set(), keepId?: string): CloudFile[] {
  // One current backup for the ACCOUNT: after a verified upload every older copy goes, whichever device made it.
  // The owner's decision, in his words: «ده مش عيب ده توزيع ادوار بدل ما الاتنين يعملوا نسخ متكرر» — one copy, and the
  // older one is removed even when the phone wrote it. Only our own named copies are ever candidates.
  const mine = files.filter((f) => f.appProperties.app === CLOUD_PROPS.app && (CLOUD_NAME.test(f.name) || ANDROID_BACKUP_NAME.test(f.name)) && !bad.has(f.id))
    .sort((a, b) => timeOf(b) - timeOf(a) || b.name.localeCompare(a.name));
  // the copy that was just uploaded and verified is never one of the candidates, even if Drive's clock says an older file is
  // newer: with a single copy kept, being wrong about that would delete the only good backup
  const keep = new Set<string>(keepId ? [keepId] : []);
  for (const f of mine) { if (keep.size >= KEEP_PC) break; keep.add(f.id); }
  return mine.filter((f) => !keep.has(f.id));
}

export class CloudBackupService {
  private connecting = false; private running = false; private timer: NodeJS.Timeout | null = null;
  /** When start() ran: the first automatic check is measured from here, so it can never come earlier than FIRST_CHECK_MS in. */
  private startedAt: number | null = null;
  /** The one armed first check (see windowReady()); null before the window said it had loaded, and once it fired. */
  private firstCheckTimer: NodeJS.Timeout | null = null;
  /** True until the first automatic check of this run: an owed upload is finished at once then, and not again on every tick. */
  private firstCheck = true;
  /** bumped on disconnect: a connect still in flight must not resurrect a link he just dropped */
  private linkGeneration = 0;
  private count: number | null = null;          // Windows backups on Drive
  private androidCount: number | null = null;   // Android backups on Drive
  constructor(private readonly db: Db, private readonly o: CloudBackupOptions) {}
  private now(): Date { return this.o.now?.() ?? new Date(); }
  private log(level: string, m: string, e?: Record<string, string | number>): void { try { this.o.log?.(level, m, e); } catch { /* ignore */ } }

  private stateCache: { mtimeMs: number; size: number; state: State } | null = null;
  /** The card polls status() as fast as every 400ms while listing; re-reading and re-parsing
   *  the state file each time is wasted disk work. The cache is validated by mtime+size, so
   *  an external write is still picked up, and save() refreshes it directly. */
  private load(): State {
    try {
      const st = fs.statSync(this.o.stateFile);
      if (this.stateCache && this.stateCache.mtimeMs === st.mtimeMs && this.stateCache.size === st.size) return this.stateCache.state;
      const state = JSON.parse(fs.readFileSync(this.o.stateFile, 'utf8')) as State;
      this.stateCache = { mtimeMs: st.mtimeMs, size: st.size, state };
      return state;
    } catch { this.stateCache = null; return {}; }
  }
  private save(s: State): void {
    fs.mkdirSync(path.dirname(this.o.stateFile), { recursive: true });
    const tmp = `${this.o.stateFile}.tmp`; fs.writeFileSync(tmp, JSON.stringify(s)); fs.renameSync(tmp, this.o.stateFile);
    try { const st = fs.statSync(this.o.stateFile); this.stateCache = { mtimeMs: st.mtimeMs, size: st.size, state: s }; }
    catch { this.stateCache = null; }
  }
  private patch(p: Partial<State>): State { const s = { ...this.load(), ...p }; this.save(s); return s; }
  private token(s: State): string { return this.o.seal.dec(s.refreshTokenEnc as string); }
  /** The stored Google link, for the launch path that signs the queue back in with no prompt. Null when not linked. */
  storedRefreshToken(): string | null {
    const s = this.load();
    if (!s.refreshTokenEnc) return null;
    try { return this.token(s); } catch { return null; }
  }
  /** The stored grant itself is dead (revoked/expired refresh): every card must agree it
   *  needs one re-link, instead of Drive saying connected while sync says unlinked. */
  markNeedsReauth(evidence = 'invalid_grant'): void {
    const s = this.load();
    if (s.refreshTokenEnc) this.patch({ needsReauth: true, needsReauthAt: this.now().toISOString(), needsReauthEvidence: evidence });
  }
  needsReauth(): boolean { return this.load().needsReauth === true; }
  reauthState(): { needsReauth: boolean; needsReauthAt: string | null; needsReauthEvidence: string | null; tokenRenewedAt: string | null } {
    const s = this.load();
    return { needsReauth: s.needsReauth === true, needsReauthAt: s.needsReauthAt ?? null, needsReauthEvidence: s.needsReauthEvidence ?? null, tokenRenewedAt: s.tokenRenewedAt ?? null };
  }
  /** Token renewal / successful exchange / Drive answer: earlier re-link evidence is stale. */
  clearNeedsReauth(): void { this.patch({ needsReauth: false, needsReauthAt: undefined, needsReauthEvidence: undefined, tokenRenewedAt: this.now().toISOString() }); }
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

  /** Daily-backup coordination state shared with the phone through the presence heartbeat (settings table). */
  coordination(): BackupCoordinationState {
    const out = emptyBackupCoordination();
    try {
      const rows = this.db.prepare("SELECT key, value FROM settings WHERE key LIKE 'backup_%'").all() as Array<{ key: string; value: string }>;
      const map: Record<string, keyof BackupCoordinationState> = {
        backup_claim_day: 'ownClaimDay', backup_claim_at: 'ownClaimAt', backup_done_day: 'ownDoneDay', backup_done_at: 'ownDoneAt',
        backup_peer_claim_day: 'peerClaimDay', backup_peer_claim_at: 'peerClaimAt', backup_peer_done_day: 'peerDoneDay', backup_peer_done_at: 'peerDoneAt',
      };
      for (const r of rows) { const f = map[r.key]; if (f) out[f] = r.value || null; }
    } catch { /* settings unreadable: coordination falls back to local gates */ }
    return out;
  }
  private putCoordination(key: string, value: string): void {
    try {
      this.db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`).run(key, value);
      this.db.prepare("UPDATE settings SET value = '' WHERE key = 'sync_presence_own_at'").run(); // publish at once
    } catch { /* never block a backup on bookkeeping */ }
  }
  private peerOnline(): boolean | null {
    try {
      const row = this.db.prepare("SELECT value FROM settings WHERE key = 'sync_presence_peer_at'").get() as { value: string } | undefined;
      const at = row?.value ? Date.parse(row.value) : NaN;
      return Number.isFinite(at) ? this.now().getTime() - at < 120_000 : null;
    } catch { return null; }
  }

  status(): CloudStatus {
    const s = this.load();
    const linked = !!s.refreshTokenEnc;
    return {
      state: this.connecting ? 'connecting' : !linked ? 'disconnected' : s.needsReauth ? 'needs_reauth' : 'connected', busy: this.running,
      hasBackupPassword: !!s.passwordEnc,
      lastBackupAt: s.lastBackupAt ?? null, lastBytes: s.lastBytes ?? null, count: this.count, androidCount: this.androidCount, lastError: s.lastError ? { code: s.lastError.code, message: s.lastError.message } : null,
      stopped: s.stopped ?? null,
      progress: this.running || this.listing ? this.progress : null,
      backupCoordination: this.coordination(), peerOnline: this.peerOnline(), ...this.reauthState(),
    };
  }

  /** A Windows notification for a manual backup only: the owner asked for it and should see how it ended. */
  private notice(n: CloudNotice): void { try { this.o.onNotice?.(n); } catch { /* ignore */ } }
  /** True while a copy or upload is running: a window closed under it is kept alive until it ends (see backgroundMode). */
  isBusy(): boolean { return this.running; }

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
  connect(rawPassword: string): void {
    if (this.connecting) throw new AppError('CONFLICT', 'الربط جارٍ الآن. أكمل الموافقة في المتصفح.', 409);
    const password = normalizeCode(rawPassword);
    if (!/^\d{4}$/.test(password)) throw new AppError('VALIDATION_ERROR', 'الرمز يجب أن يكون 4 أرقام', 422);
    if (!this.o.seal.available()) throw new AppError('VALIDATION_ERROR', cloudText('seal_unavailable'), 422);
    this.connecting = true;
    const generation = this.linkGeneration;
    this.patch({ lastError: undefined });
    void (async () => {
      try {
        const refresh = await this.o.drive.authorize();
        await this.o.drive.list(refresh);      // proves the Drive API is on and the scope works BEFORE we call it connected
        if (generation !== this.linkGeneration) { this.connecting = false; return; } // disconnected mid-connect
        this.patch({ refreshTokenEnc: this.o.seal.enc(refresh), passwordEnc: this.o.seal.enc(password), connectedAt: this.now().toISOString(), needsReauth: false, needsReauthAt: undefined, needsReauthEvidence: undefined, tokenRenewedAt: this.now().toISOString(), lastError: undefined, failures: 0, nextAttemptAt: undefined });
        this.log('INFO', 'cloud backup: linked');
        // The same consent carried the identity: hand the id_token to whoever signs the queue in. Nothing is stored.
        const idToken = this.o.drive.lastIdToken?.() ?? null;
        if (idToken && this.o.onSignedIn) {
          try { await this.o.onSignedIn(idToken); } catch (e) { this.log('WARN', 'cloud backup: the queue could not use the sign-in', { detail: (e as Error)?.message ?? 'unknown' }); }
        }
        this.connecting = false;
        void this.runNow(true, true).catch(() => { /* recorded in lastError */ });
      } catch (e) {
        this.connecting = false;
        const ce = this.fail(e, 'connect');
        this.patch({ lastError: { code: ce.code, message: ce.message, at: this.now().toISOString() } });
      }
    })();
  }

  /**
   * Linking ONLY the Google account: the consent, and nothing else. The four-digit code is the password the backup FILES are
   * encrypted with, and it is asked where a backup is actually written — so a shop that only wants the queue never invents one.
   * Until the code is chosen (setPassword below, from the backup card) no backup can run, and the card says so plainly
   * instead of showing «متصل» with a button that only fails.
   */
  link(): void {
    if (this.connecting) throw new AppError('CONFLICT', 'الربط جارٍ الآن. أكمل الموافقة في المتصفح.', 409);
    this.connecting = true;
    const generation = this.linkGeneration;
    this.patch({ lastError: undefined });
    void (async () => {
      try {
        const refresh = await this.o.drive.authorize();
        await this.o.drive.list(refresh);                 // proves the Drive API is on and the scope works BEFORE we call it linked
        if (generation !== this.linkGeneration) { this.connecting = false; return; } // disconnected mid-link
        this.patch({ refreshTokenEnc: this.o.seal.enc(refresh), connectedAt: this.now().toISOString(), needsReauth: false, needsReauthAt: undefined, needsReauthEvidence: undefined, tokenRenewedAt: this.now().toISOString(), lastError: undefined, failures: 0, nextAttemptAt: undefined });
        this.log('INFO', 'cloud backup: account linked (no backup password yet)');
        const idToken = this.o.drive.lastIdToken?.() ?? null;
        if (idToken && this.o.onSignedIn) {
          try { await this.o.onSignedIn(idToken); } catch (e) { this.log('WARN', 'cloud backup: the queue could not use the sign-in', { detail: (e as Error)?.message ?? 'unknown' }); }
        }
        this.connecting = false;
      } catch (e) {
        this.connecting = false;
        const ce = this.fail(e, 'connect');
        this.patch({ lastError: { code: ce.code, message: ce.message, at: this.now().toISOString() } });
      }
    })();
  }

  /**
   * Choosing the 4-digit backup code for an account that is ALREADY linked (the sign-in path stored no code). This is the
   * missing step that used to leave the card showing «متصل» while every backup failed: the code is saved sealed, exactly
   * like connect() saves it, and the first copy is uploaded right away, like the first copy after linking. It only ever
   * SETS a missing code: when one is already saved it refuses, so a stray press can never silently change the code the
   * copy on Drive is protected with (changing it belongs with a deliberate re-link, not here).
   */
  setPassword(rawPassword: string): void {
    const password = normalizeCode(rawPassword);
    if (!/^\d{4}$/.test(password)) throw new AppError('VALIDATION_ERROR', 'الرمز يجب أن يكون 4 أرقام', 422);
    if (this.connecting) throw new AppError('CONFLICT', 'الربط جارٍ الآن. أكمل الموافقة في المتصفح.', 409);
    const s = this.load();
    if (!s.refreshTokenEnc) throw new AppError('CONFLICT', 'اربط حساب Google أولًا، ثم اختر رمز النسخة.', 409);
    if (s.passwordEnc) throw new AppError('CONFLICT', 'رمز النسخة مضبوط بالفعل', 409);
    if (!this.o.seal.available()) throw new AppError('VALIDATION_ERROR', cloudText('seal_unavailable'), 422);
    this.patch({ passwordEnc: this.o.seal.enc(password), lastError: undefined, failures: 0, nextAttemptAt: undefined });
    this.log('INFO', 'cloud backup: backup code set for the already-linked account');
    void this.runNow(true, true).catch(() => { /* recorded in lastError */ });
  }

  async disconnect(): Promise<void> {
    this.linkGeneration += 1;
    const s = this.load();
    if (s.refreshTokenEnc) { try { await this.o.drive.revoke(this.token(s)); } catch { /* offline is fine */ } }
    this.save({});
    this.count = null; this.androidCount = null;
    this.log('INFO', 'cloud backup: unlinked');
    // The same consent signs the queue in. Dropping the link must drop that session too: otherwise the sync card keeps
    // saying «المستمع شغال» while this one truthfully says «مش مربوط», and the program keeps exchanging with an account
    // he just disconnected. One link, one state.
    try { this.o.onDisconnected?.(); } catch { /* never block the unlink on it */ }
  }

  /**
   * Fingerprint of the shop's DATA (rows of every table), used by the «only if the data changed» check.
   * Bookkeeping is left out on purpose: the activity log, the security log, the last-login stamp and the local-backup stamp
   * change on their own (a login, a page view, a local backup) and must never count as «the shop's data changed».
   * Read-only, one pass, and cheap: no table here holds files (photos stay on the phone).
   */
  private async dataSignature(): Promise<string> {
    if (!this.o.dataSignature) return dataSignature(this.db);
    try { return await this.o.dataSignature(); }
    catch (e) {
      // Never fail open (a missed copy) and never fail closed (an upload on every check): if the worker cannot answer, the
      // fingerprint is read here, on this thread, exactly as before.
      this.log('WARN', 'cloud backup: the fingerprint worker did not answer, reading it on the main thread', { code: String((e as { code?: unknown })?.code ?? 'unknown') });
      return dataSignature(this.db);
    }
  }


  /** One backup now. `force` skips the "only if the data changed" check (the owner pressed the button). `manual` = the owner asked for it now. */
  async runNow(force: boolean, manual = false): Promise<void> {
    if (this.o.backupAllowed && !this.o.backupAllowed()) {
      throw new AppError('FEATURE_LOCKED', 'ميزة النسخ الاحتياطي غير مشمولة في ترخيصك الحالي. رقِّ اشتراكك لتفعيلها بالتواصل مع الدعم.', 403);
    }
    const s0 = this.load();
    if (!s0.refreshTokenEnc) throw new AppError('CONFLICT', 'حساب Google غير مربوط', 409);
    if (!s0.passwordEnc) throw new AppError('CONFLICT', 'الحساب مربوط، لكن لم يُختر رمز النسخة (4 أرقام) بعد. اختره من بطاقة النسخ الاحتياطي ثم انسخ.', 409);
    if (this.running) return;
    this.running = true;
    this.progress = { phase: 'packing', percent: 0, sent: 0, total: 0 };
    // He asked for this copy (the button, or the first one after linking): a stop recorded by a failure is no longer an
    // obstacle — this attempt is the answer to it.
    if (manual && s0.stopped) this.patch({ stopped: undefined, failures: 0, nextAttemptAt: undefined });
    // The copy lives in a folder of its own next to the state file, not in a throwaway temp dir: an upload that is
    // interrupted keeps its bytes and its Drive session, and the next attempt continues from the byte Google holds.
    const staging = path.join(path.dirname(this.o.stateFile), 'cloud-staging');
    try {
      const refresh = this.token(s0); const password = this.o.seal.dec(s0.passwordEnc);
      const now = this.now();
      this.pruneStaged(staging, s0.pending?.name);
      // «only if the data changed» compares the DATA, not the database file: a login row, the last-login stamp or any other
      // bookkeeping write changes the file's bytes without touching one repair, item or customer.
      //
      // A forced copy (the button, or the first copy after linking) has nothing to compare: the owner asked for it. Reading
      // the whole database first only delayed the button by half a second, so it is skipped here and recorded after the
      // upload instead. The automatic check asks changeSignal() first, which is three tiny queries, and only reads the whole
      // database when something was actually written since the last comparison.
      const signal = this.changeSignal();
      let dataSig: string | null = null;
      if (!force) {
        if (signal !== null && signal === s0.lastSignal) {
          this.patch({ lastCheckAt: now.toISOString(), lastSignal: signal, failures: 0, nextAttemptAt: undefined, lastError: undefined, ...(s0.pending ? { pending: undefined } : {}) });
          if (s0.pending) this.discardStaged(staging, s0.pending.name);   // Drive already holds this data: the packed copy is redundant
          return;
        }
        dataSig = await this.dataSignature();
        if (dataSig === s0.lastDataSig) {
          // nothing changed: nothing to upload, and the copy already on Drive is current. The DAY is not closed here:
          // lastSuccessDay stays as it was, so if real work happens later today, that day's one automatic copy still
          // goes up on a later check. Only a successful upload closes the day.
          // A copy an earlier attempt packed is now redundant: Drive already holds this data. Drop it rather than upload it.
          this.patch({ lastCheckAt: now.toISOString(), lastSignal: signal ?? s0.lastSignal, failures: 0, nextAttemptAt: undefined, lastError: undefined, ...(s0.pending ? { pending: undefined } : {}) });
          if (s0.pending) this.discardStaged(staging, s0.pending.name);
          return;
        }
      }
      // the database must be healthy BEFORE anything is written or uploaded: a damaged database never becomes a backup (and nothing is deleted)
      this.putCoordination('backup_claim_day', backupDayOf(now.getTime()));
      this.putCoordination('backup_claim_at', now.toISOString());
      // A copy packed by an earlier attempt is uploaded as it is: its bytes are what the Drive session already holds, and
      // re-packing 77 MB to start again at byte 0 is how a slow line never finished. Its own data signature travels with it.
      const kept = this.staged(s0, staging);
      let name: string; let out: string; let bytes: number; let packedSig: string; let header: BackupHeader;
      if (kept) {
        // the data signature travels WITH the copy (a copy adopted from disk has none recorded: it is read again after upload)
        name = kept.name; out = kept.out; bytes = kept.bytes; packedSig = kept.dataSig;
        header = readBackupHeader(out).header;
        this.log('INFO', 'cloud backup: continuing the copy an earlier attempt packed', { name, bytes });
      } else {
        name = `pc-backup-${localStamp(now)}.msbak`; out = path.join(staging, name);
        // Nothing expensive runs here any more: folding the write-ahead log, the health check and writing the file all
        // happen on the packing worker when the program has one (electron/backup-worker.ts). The inline path below keeps
        // the fold on this thread, which is only reached by a build without a worker or after one failed to run.
        const packInline = (): { header: BackupHeader; bytes: number } => {
          // The WAL is folded back into the database first, so the copy is one file and the check sees everything.
          this.db.pragma('wal_checkpoint(TRUNCATE)');
          const check = this.db.pragma('quick_check') as Array<Record<string, string>>;
          if (!check.every((r) => Object.values(r)[0] === 'ok')) throw cloudError('db_check_failed');
          const made = writeBackupV3({ dbPath: this.o.dbPath, outPath: out, key: this.o.key, password, now,
            slim: (copyPath) => slimBackupCopy(copyPath, this.o.key, { plaintext: true }) });
          return { header: made, bytes: fs.statSync(out).size };
        };
        let made: { header: BackupHeader; bytes: number; checkpoint?: string };
        if (this.o.packBackup) {
          try { made = await this.o.packBackup({ dbPath: this.o.dbPath, outPath: out, key: this.o.key, password, now }); }
          catch (e) {
            // a damaged database is the one failure the card must name exactly, so it is not reported as an internal error
            if ((e as { code?: unknown }).code === 'db_check_failed') throw cloudError('db_check_failed');
            // A worker that cannot run must never cost him his backup: do the work here once, and leave a line saying why.
            this.log('WARN', 'cloud backup: the packing worker did not run, packing on the main thread', { code: String((e as { code?: unknown }).code ?? 'unknown') });
            made = packInline();
          }
          // A log that could not be folded is recorded, not repeated to him: the copy is complete either way (the worker
          // takes a snapshot when the fold is blocked), and only the freshness of the file could differ.
          if (made.checkpoint && made.checkpoint !== 'ok') {
            this.log('WARN', 'cloud backup: the write-ahead log could not be folded before the copy', { outcome: made.checkpoint });
          }
        } else made = packInline();
        header = made.header; bytes = made.bytes;
        packedSig = dataSig ?? '';
        this.patch({ pending: { name, bytes, dataSig: packedSig, at: now.toISOString() } });
      }
      this.progress = { phase: 'uploading', percent: 0, sent: 0, total: bytes };
      await this.o.drive.upload(refresh, name, out, { ...CLOUD_PROPS, format: cloudFormatOf(header.v) }, (p: UploadProgress) => this.report('uploading', p), { sessionFile: `${out}.session` });
      // VERIFY before anything is deleted: the file must be on Drive with exactly our size, and its header must be readable and describe our database
      this.progress = { phase: 'checking', percent: 100, sent: bytes, total: bytes };
      const bad = new Set(this.load().badIds ?? []);
      const after = await this.o.drive.list(refresh);
      const up = pcFiles(after, bad).filter((f) => f.name === name).sort((x, y) => timeOf(y) - timeOf(x))[0];
      if (!up) throw cloudError('verify_missing');
      const reject = (code: string, extra?: string): never => { this.patch({ badIds: [...bad, up.id] }); throw cloudError(code, extra); };
      if (up.size !== bytes) reject('verify_size', `${up.size}/${bytes}`);
      const download = this.o.drive.download?.bind(this.o.drive);
      if (download) {
        const vdir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-verify-'));
        try {
          const vtmp = path.join(vdir, 'header.msbak');
          await download(refresh, up.id, vtmp, { start: 0, end: HEADER_BYTES - 1 });       // a network failure here is NOT proof the file is bad: it just stops (nothing deleted)
          let got: BackupHeader | null = null;
          try { got = readBackupHeader(vtmp).header; } catch { got = null; }
          if (!got || got.dbSha256 !== header.dbSha256 || got.dbBytes !== header.dbBytes) reject('verify_header');
        }
        finally { fs.rmSync(vdir, { recursive: true, force: true }); }
      }
      this.progress = { phase: 'cleanup', percent: 100, sent: bytes, total: bytes };
      // A forced copy skipped the comparison: record the fingerprint now, once, so tomorrow's automatic check can still
      // say «nothing changed» without uploading. The button never waited for it.
      if (!packedSig) packedSig = await this.dataSignature();
      this.patch({ lastBackupAt: now.toISOString(), lastBytes: bytes, lastDbSha: header.dbSha256, lastDataSig: packedSig, lastSignal: this.changeSignal() ?? undefined, pending: undefined, lastCheckAt: now.toISOString(), lastSuccessDay: dayOf(now), failures: 0, nextAttemptAt: undefined, stopped: undefined, lastError: undefined, needsReauth: false, needsReauthAt: undefined, needsReauthEvidence: undefined, tokenRenewedAt: now.toISOString() });
      this.putCoordination('backup_done_day', backupDayOf(now.getTime()));
      this.putCoordination('backup_done_at', now.toISOString());
      this.discardStaged(staging, name);                       // verified and recorded: the staged copy and its session are done
      if (manual) this.notice({ kind: 'success', message: `تم رفع نسخة احتياطية إلى Google Drive (${kb(bytes)}).` });
      try {
        const doomed = filesToDelete(after, now, bad, up.id);                    // every older copy except this verified one: one current backup total
        for (const f of doomed) await this.o.drive.remove(refresh, f.id);
        const gone = new Set(doomed.map((f) => f.id));
        this.count = pcFiles(after, bad).filter((f) => !gone.has(f.id)).length;
        this.androidCount = after.filter((f) => f.appProperties.platform === ANDROID_PROPS.platform && ANDROID_BACKUP_NAME.test(f.name)).length;
        const still = new Set(after.map((f) => f.id)); const keepBad = [...bad].filter((id) => still.has(id));
        if (keepBad.length !== bad.size) this.patch({ badIds: keepBad });
      } catch (e) { this.fail(e, 'retention'); }
    } catch (e) {
      const ce = this.fail(e, 'backup');
      const s = this.load(); const failures = (s.failures ?? 0) + 1;
      const wait = RETRY_MINUTES[Math.min(failures - 1, RETRY_MINUTES.length - 1)]!;
      const revoked = RELINK_CODES.has(ce.code);
      const permanent = isPermanentFailure(ce.code);
      const at = this.now().toISOString();
      const patch: Partial<State> = {
        failures, lastError: { code: ce.code, message: ce.message, at },
        // Worth retrying: the 15/30/60 minute marker stays. Not worth retrying: no marker, one stop recorded instead.
        nextAttemptAt: permanent ? undefined : new Date(this.now().getTime() + wait * 60_000).toISOString(),
        ...(permanent ? { stopped: { code: ce.code, message: ce.message, at } } : {}),
        ...(revoked ? { needsReauth: true, needsReauthAt: at, needsReauthEvidence: ce.code } : {}),
      };
      // First automatic network failure (typically the startup fetch_failed that heals in
      // seconds): retry quietly in 2 minutes, no error on the card and no toast. Only a
      // repeated failure, or a manual backup he asked for, surfaces.
      if (ce.code === 'network' && !manual && failures < 2) {
        this.patch({ failures, nextAttemptAt: new Date(this.now().getTime() + 2 * 60_000).toISOString(), lastError: undefined });
        throw ce;
      }
      const today = dayOf(this.now());
      if (s.lastNoticeDay !== today) { patch.lastNoticeDay = today; try { this.o.onFailureNotice?.(ce.message); } catch { /* ignore */ } }
      this.patch(patch);
      if (manual) this.notice({ kind: 'failure', message: `تعذّر رفع النسخة الاحتياطية إلى Google Drive: ${ce.message}` });
      throw ce;
    } finally { this.running = false; this.progress = null; try { this.o.onIdle?.(); } catch { /* the caller's own business */ } }
  }

  /**
   * A cheap stand-in for the fingerprint: the journal's last sequence, and the newest stamp on the settings and shop rows.
   * Every shop write is journaled for the sync, so if neither moved, the whole-database pass cannot come out different —
   * and the pass costs about 650 ms on his shop, against a few milliseconds for these three queries. Null when it cannot
   * be read: then the real pass runs, exactly as before.
   */
  private changeSignal(): string | null {
    try {
      const j = this.db.prepare('SELECT COALESCE(max(seq), 0) AS s FROM change_log').get() as { s: number };
      const st = this.db.prepare("SELECT COALESCE(max(updated_at), '') AS u FROM settings").get() as { u: string };
      const sp = this.db.prepare("SELECT COALESCE(max(updated_at), '') AS u FROM shop_profile").get() as { u: string };
      // The journal covers every write the program makes, but not one made straight against the database (a repair, a
      // migration). The files cover that: a commit always touches the write-ahead log, and a checkpoint touches the
      // database file. Two stat() calls, and either moving means «read the whole thing».
      const stamp = (file: string): string => { try { const f = fs.statSync(file); return `${f.size}:${f.mtimeMs}`; } catch { return '-'; } };
      return `${j.s}|${st.u}|${sp.u}|${stamp(this.o.dbPath)}|${stamp(`${this.o.dbPath}-wal`)}`;
    } catch { return null; }
  }

  /** The copy a previous attempt packed and did not finish: the same file, the same size, packed less than two days ago. */
  private staged(s: State, dir: string): { name: string; out: string; bytes: number; dataSig: string } | null {
    const p = s.pending ?? this.adoptStaged(dir);
    if (!p || !CLOUD_NAME.test(p.name ?? '')) return null;
    const out = path.join(dir, p.name);
    try {
      const st = fs.statSync(out);
      if (st.size !== p.bytes) return null;
      if (Date.now() - Date.parse(p.at) > 2 * 24 * 3_600_000) { this.discardStaged(dir, p.name); return null; }   // stale: pack fresh
      return { name: p.name, out, bytes: p.bytes, dataSig: p.dataSig };
    } catch { return null; }
  }
  /**
   * A copy that was packed and whose record never reached the state file (the program died between the finished file and the
   * bookkeeping line). The file itself is the proof: it must read as a complete copy — a readable header and exactly the bytes
   * that header describes — or it is left for pruneStaged. Adopting it is what makes a restart in the middle of an upload cost
   * the bytes already on Drive and not a second 77 MB pack.
   */
  private adoptStaged(dir: string): State['pending'] | null {
    let names: string[];
    try { names = fs.readdirSync(dir).filter((n) => CLOUD_NAME.test(n)); } catch { return null; }
    let best: State['pending'] | null = null;
    for (const name of names) {
      const out = path.join(dir, name);
      try {
        const st = fs.statSync(out);
        const { header, dataOffset } = readBackupHeader(out);
        if (st.size !== dataOffset + header.dbBytes) continue;                 // half a file: not a copy
        if (!best || Date.parse(header.createdAt) > Date.parse(best.at)) best = { name, bytes: st.size, dataSig: '', at: header.createdAt };
      } catch { /* not a copy: leave it to pruneStaged */ }
    }
    if (best) {
      this.patch({ pending: best });
      this.log('INFO', 'cloud backup: adopted a copy an earlier run packed', { name: best.name, bytes: best.bytes });
    }
    return best;
  }
  /** Removes a staged copy and the Drive session that belonged to it. Best effort: a leftover file is only disk space. */
  private discardStaged(dir: string, name?: string): void {
    try {
      const names = name ? [name] : fs.readdirSync(dir).filter((n) => !n.endsWith('.session'));
      for (const n of names) { fs.rmSync(path.join(dir, n), { force: true }); fs.rmSync(path.join(dir, `${n}.session`), { force: true }); }
    } catch { /* ignore */ }
  }
  /** Anything in the staging folder that is not the copy we are continuing and is older than two days goes. */
  private pruneStaged(dir: string, keep?: string): void {
    try {
      const cutoff = Date.now() - 2 * 24 * 3_600_000;
      for (const n of fs.readdirSync(dir)) {
        if (keep && (n === keep || n === `${keep}.session`)) continue;
        const f = path.join(dir, n);
        try { if (fs.statSync(f).mtimeMs < cutoff) fs.rmSync(f, { force: true }); } catch { /* ignore */ }
      }
    } catch { /* the folder does not exist yet */ }
  }

  /** The local calendar day of the last successful upload, or null when none ever succeeded. Older state files may only carry lastBackupAt. */
  private lastSuccessDay(s: State): string | null {
    if (s.lastSuccessDay) return s.lastSuccessDay;
    const t = s.lastBackupAt ? Date.parse(s.lastBackupAt) : NaN;
    return Number.isFinite(t) ? dayOf(new Date(t)) : null;
  }

  /**
   * Called every minute (and seconds after launch, on resume and on window focus): the ONE automatic backup of the day.
   * Due when no copy has succeeded yet today — so a day missed while the program was closed is caught up at the next
   * launch, whatever the hour — and the data changed since the last uploaded copy (runNow compares). A failure keeps
   * the day open and retries after 15 / 30 / 60 minutes; the first success, automatic or manual, closes the day.
   */
  async tick(): Promise<void> {
    const s = this.load();
    // Runs on its own timer from the moment the program starts: it does not depend on the screen, the manager/technician mode or Settings.
    const skip = (why: string): void => { this.log('INFO', `cloud backup: auto skipped (${why})`); };
    if (this.o.backupAllowed && !this.o.backupAllowed()) return;   // backup not in the license: no automatic copy, no noise
    if (!s.refreshTokenEnc) return;                       // not linked: nothing to do, nothing to log every minute
    if (!s.passwordEnc) {
      // Linked through sign-in, code not chosen yet: no backup can run until he picks it on the backup card. Recorded
      // once, not rewritten (or re-logged) every minute.
      if (s.lastError?.code !== 'no_password') {
        skip('no backup code chosen yet');
        this.patch({ lastError: { code: 'no_password', message: 'الحساب مربوط، لكن لم يُختر رمز النسخة (4 أرقام) بعد. اختره من بطاقة النسخ الاحتياطي ليبدأ النسخ إلى Google Drive.', at: this.now().toISOString() } });
      }
      return;
    }
    if (s.needsReauth) return skip('needs reauth');
    if (this.running || this.connecting) return;
    const now = this.now();
    // A failure a retry cannot change stops the automatic copy: repeating it every hour would never end and would keep
    // telling him the same thing. One quiet probe a day keeps the door open for the cause disappearing on its own.
    if (s.stopped) {
      const at = Date.parse(s.stopped.at);
      if (!Number.isFinite(at) || now.getTime() - at < STOPPED_RETRY_MS) return skip(`stopped: ${s.stopped.code}`);
      this.patch({ stopped: undefined });
    }
    // A copy an earlier run packed and did not finish uploading is the first thing done after launch: its bytes are the
    // ones Google's session already holds, so the daily gate, the comparison interval and the retry wait do not apply.
    const owed = !!s.pending;
    // The daily gate: a copy already succeeded today (automatic, manual, or the first one after linking / choosing the
    // code), so no second automatic upload today however much the data changes. `>=` also covers a clock set backwards:
    // manual backup still works, the automatic one waits for the calendar to pass that day again. This is the normal
    // state for most of the day, so it returns quietly instead of logging every minute.
    const doneDay = this.lastSuccessDay(s);
    if (!owed && doneDay !== null && doneDay >= dayOf(now)) return;
    // One daily copy per account: skip when the phone already did today's or
    // holds a fresh claim; a stale claim expires and the computer covers.
    const decision = decideDailyBackup({ role: 'pc', nowMs: now.getTime(), peerOnline: this.peerOnline(), state: this.coordination() });
    if (!owed && decision.action === 'skip') return;
    // Still due. A pending retry keeps its own 15/30/60 minute time, checked before the comparison interval; a failure
    // does not stamp lastCheckAt, or the retry would wait for a whole interval on top of its own wait.
    // Still due. A pending retry keeps its own 15/30/60 minute time, checked before the comparison interval; a failure
    // does not stamp lastCheckAt, or the retry would wait for a whole interval on top of its own wait. The ONE exception
    // is the first check after launch with a copy already packed: the program was closed, not the line — that copy is
    // finished at once, and the backoff applies from then on.
    const launch = this.firstCheck;
    this.firstCheck = false;
    if (s.nextAttemptAt && !(owed && launch) && now.getTime() < Date.parse(s.nextAttemptAt)) return skip('waiting for retry time');
    if (!owed && s.lastCheckAt && now.getTime() - Date.parse(s.lastCheckAt) < CHECK_MINUTES * 60_000) return;
    this.log('INFO', owed ? 'cloud backup: finishing the copy an earlier run started' : 'cloud backup: auto check starting');
    try { await this.runNow(false); } catch { /* already recorded */ }
  }
  get onRestoreStaged(): (() => void) | undefined { return this.o.onRestoreStaged; }

  /**
   * The backups in the owner's hidden Drive folder, as the card shows them: our own Windows ones and the phone's, each list newest first
   * with the newest flagged and only the newest two kept in the answer. The counts are of EVERYTHING of that kind on Drive.
   * Headers only (64 KiB each): the schema shown is a hint. One Drive listing and one header read per file drive the progress bar.
   */
  async listDrive(): Promise<DriveBackups> {
    const s = this.load();
    if (!s.refreshTokenEnc) throw new AppError('CONFLICT', 'حساب Google غير مربوط', 409);
    const download = this.o.drive.download?.bind(this.o.drive);
    if (!download) throw new AppError('INTERNAL_ERROR', cloudText('no_download'), 503);
    const refresh = this.token(s);
    const track = !this.running;                                                         // never touch a running backup's numbers
    if (track) { this.listing = true; this.progress = { phase: 'listing', percent: 0, sent: 0, total: 0 }; }
    try {
      let files: CloudFile[];
      try { files = await this.o.drive.list(refresh); this.clearNeedsReauth(); } catch (e) { throw this.fail(e, 'drive-list'); } // Drive answered with the stored grant: any reauth flag was stale
      const bad = new Set(s.badIds ?? []);
      const win = pcFiles(files, bad);
      const and = files.filter((f) => f.appProperties.platform === ANDROID_PROPS.platform
        && f.appProperties.format === ANDROID_PROPS.format && ANDROID_BACKUP_NAME.test(f.name));
      const steps = win.length + and.length + 1;                                         // the Drive listing is step 1, then one header per file
      if (track) this.report('listing', { sent: 1, total: steps });
      let done = 1;
      const rowsOf = async (list: CloudFile[]): Promise<Array<Omit<AndroidBackup, 'newest'> & { driveTime: string }>> => {
        const rows: Array<Omit<AndroidBackup, 'newest'> & { driveTime: string }> = [];
        for (const f of list) {
          const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-head-'));
          const tmp = path.join(dir, 'header.msbak');
          let schemaVersion: number | null = null; let made = f.createdTime || (dateFromName(f.name)?.toISOString() ?? '');
          try {
            await download(refresh, f.id, tmp, { start: 0, end: HEADER_BYTES - 1 });
            const { header } = readBackupHeader(tmp);
            schemaVersion = header.v === 2 ? header.schemaVersion ?? null : null;
            if (Number.isFinite(Date.parse(header.createdAt))) made = header.createdAt;   // when the backup was MADE (not when it was uploaded)
          } catch { /* the file still shows in the list; a restore explains what is wrong with it */ }
          finally { fs.rmSync(dir, { recursive: true, force: true }); }
          rows.push({ id: f.id, name: f.name, createdAt: made, bytes: f.size, schemaVersion, driveTime: f.createdTime });
          done++; if (track) this.report('listing', { sent: done, total: steps });
        }
        return rows;
      };
      const windows = markNewest(await rowsOf(win)); const android = markNewest(await rowsOf(and));
      this.count = win.length; this.androidCount = and.length;
      return { windows: windows.slice(0, SHOW_PER_LIST), android: android.slice(0, SHOW_PER_LIST), windowsCount: win.length, androidCount: and.length };
    } finally { if (track) { this.listing = false; this.progress = null; } }
  }

  /** Kept for the older /android route: the Android list only. */
  async listAndroid(): Promise<AndroidBackup[]> { return (await this.listDrive()).android; }

  /**
   * Restores one backup from Drive: download it, check it exactly like a local backup (PIN, integrity, schema) and stage it (this device's app
   * lock and technicians are kept, see restoreMerge.ts). The running database is not touched; the card then restarts the program and the swap
   * happens before the database opens. `kind` decides which files the id may name: a Windows id is refused on the Android path and the other
   * way round. Nothing on Drive is deleted or overwritten here.
   */
  async restoreFromDrive(kind: 'windows' | 'android', id: string, pin: string): Promise<{ staged: true; name: string }> {
    const s = this.load();
    if (!s.refreshTokenEnc) throw new AppError('CONFLICT', 'حساب Google غير مربوط', 409);
    if (this.running) throw new AppError('CONFLICT', 'يوجد نسخ جارٍ إلى Google Drive الآن. انتظر حتى ينتهي ثم حاول مرة أخرى.', 409);
    if (!this.o.sealKey || !this.o.onRestoreStaged) throw new AppError('INTERNAL_ERROR', 'الاسترجاع غير متاح في هذا الوضع', 503);
    const download = this.o.drive.download?.bind(this.o.drive);
    if (!download) throw new AppError('INTERNAL_ERROR', cloudText('no_download'), 503);
    const refresh = this.token(s);
    let files: CloudFile[];
    try { files = await this.o.drive.list(refresh); } catch (e) { throw this.fail(e, 'drive-list'); }
    const file = files.find((f) => f.id === id);
    const isWindows = !!file && pcFiles([file], new Set(s.badIds ?? [])).length === 1;
    const isAndroid = !!file && file.appProperties.platform === ANDROID_PROPS.platform && ANDROID_BACKUP_NAME.test(file.name);
    if (!file || (kind === 'windows' ? !isWindows : !isAndroid)) throw new AppError('NOT_FOUND', 'النسخة غير موجودة على Google Drive.', 404);
    const password = kind === 'windows' ? plainArabicDigits(pin) : pin;   // Arabic digits are accepted for both
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-drive-'));
    const tmp = path.join(dir, file.name);
    this.running = true; this.progress = { phase: 'downloading', percent: 0, sent: 0, total: file.size };
    try {
      try { await download(refresh, id, tmp, undefined, (p: UploadProgress) => this.report('downloading', p)); } catch (e) { throw this.fail(e, 'drive-download'); }
      this.progress = { phase: 'verifying', percent: 100, sent: file.size, total: file.size };
      stageRestore({
        dataDir: path.dirname(this.o.dbPath), backupFile: tmp, password, sourceName: file.name, sealKey: this.o.sealKey, localDb: this.db,
        ...(this.o.migrationsDir ? { migrationsDir: this.o.migrationsDir } : {}),
      });
      return { staged: true, name: file.name };
    } finally { this.running = false; this.progress = null; fs.rmSync(dir, { recursive: true, force: true }); }
  }
  restoreAndroid(id: string, pin: string): Promise<{ staged: true; name: string }> { return this.restoreFromDrive('android', id, pin); }
  restoreWindows(id: string, pin: string): Promise<{ staged: true; name: string }> { return this.restoreFromDrive('windows', id, pin); }

  start(): void {
    if (!this.timer) {
      // Half-written copies from a run that was killed are swept once at start: they are never read, and they would only
      // sit in the staging folder for two days.
      const swept = sweepBackupParts(path.join(path.dirname(this.o.stateFile), 'cloud-staging'));
      if (swept) this.log('INFO', 'cloud backup: removed half-written copies from an earlier run', { files: swept });
      this.startedAt = Date.now();
      this.timer = setInterval(() => { void this.tick(); }, 60_000); this.timer.unref?.();
    }
  }
  /**
   * The window has finished loading: the first automatic check of this run may now be armed.
   *
   * The check used to be a blind ten-second timer started with the program, so it landed while the screens were still opening
   * the database and drawing their first lists. Now it starts from the window's own signal (electron/main.ts calls this on
   * did-finish-load) and never earlier than FIRST_CHECK_MS into the run, whichever of the two comes last. Called again — a
   * second window, a reload — it does nothing, so there is still exactly one first check. The minute interval keeps running
   * on its own, so a start that never loads a window (into the tray) still gets its copy. Returns how long it waited, so the
   * proof in tests/backupOffMainThread_smoke.ts can assert it instead of sleeping a minute.
   */
  windowReady(): number {
    if (this.firstCheckTimer) return 0;
    const floor = this.o.firstCheckMs ?? FIRST_CHECK_MS;
    const wait = Math.max(0, (this.startedAt ?? Date.now()) + floor - Date.now());
    this.firstCheckTimer = setTimeout(() => { this.firstCheckTimer = null; void this.tick(); }, wait);
    this.firstCheckTimer.unref?.();
    this.log('INFO', 'cloud backup: the first automatic check is armed', { inSeconds: Math.round(wait / 1000) });
    return wait;
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer); this.timer = null;
    if (this.firstCheckTimer) clearTimeout(this.firstCheckTimer); this.firstCheckTimer = null;
  }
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
