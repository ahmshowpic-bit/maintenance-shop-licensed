import type { IsoDateTime } from './common';

export interface SettingsData {
  shopName: string; shopPhone: string; shopAddress: string;
  /** True when the 4-digit app lock is on (the PIN itself never leaves the server). */
  pinEnabled: boolean;
  /** Minutes of no activity before the program locks itself (0 = never). */
  autoLockMinutes: number;
  /** Show the counts of ready/late devices on the lock screen (no money). */
  lockTeaser: boolean;
  backup: { available: boolean; canRestore: boolean; dir: string | null; lastBackupAt: IsoDateTime | null };
}
export interface ShopInfoBody { shopName?: string; shopPhone?: string; shopAddress?: string; autoLockMinutes?: number; lockTeaser?: boolean }
export interface BackupInfo { name: string; size: number; createdAt: IsoDateTime }
/** Live progress of a running Drive backup (null when nothing is running). percent is 0-100. */
export interface CloudProgress { phase: 'packing' | 'uploading' | 'downloading' | 'verifying' | 'listing' | 'checking' | 'cleanup'; percent: number; sent: number; total: number }
export interface CloudBackupStatus {
  state: 'disconnected' | 'connecting' | 'connected' | 'needs_reauth'; busy: boolean;
  lastBackupAt: IsoDateTime | null; lastBytes: number | null; count: number | null; androidCount: number | null; lastError: { code: string; message: string } | null;
  /** Set when the automatic copy stopped on a failure a retry cannot change: the card says so instead of repeating it. */
  stopped?: { code: string; message: string; at: string } | null;
  /** Filled while a backup is running, so the card can draw a real progress bar. */
  progress: CloudProgress | null;
  needsReauthAt?: string | null; needsReauthEvidence?: string | null; tokenRenewedAt?: string | null;
}

/** The newest database schema this build knows how to open. A database or a backup above it belongs to a newer program. */
export const APP_SCHEMA_MAX = 60;
/** A backup made by the Android app, listed from the owner's Google Drive (hidden app folder). */
export interface AndroidBackupInfo {
  id: string; name: string; createdAt: IsoDateTime; bytes: number;
  /** True for the backup that was made last (the phone's own header time; Drive's time if the header could not be read). At most one row. */
  newest: boolean;
  /** Header hint only (the phone's schema); null when the file does not say. The real version is read from schema_migrations at restore. */
  schemaVersion: number | null;
}

/** The Drive card's lists: this device's Windows backups and the phone's, newest first, two at most each; the counts cover everything of that kind on Drive. */
export interface DriveBackupsInfo { windows: AndroidBackupInfo[]; android: AndroidBackupInfo[]; windowsCount: number; androidCount: number }
