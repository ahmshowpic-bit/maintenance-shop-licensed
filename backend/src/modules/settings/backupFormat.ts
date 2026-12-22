import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AppError } from '../../core/errors';

/**
 * Portable backup (.msbak). Two versions of the same container:
 *
 *   "MSBAK001" (8 bytes) | header length (uint32 BE) | header (JSON, UTF-8) | database bytes (as they are on disk)
 *
 * v1 (Windows, written by this program): the database key is random and sealed to this Windows user (DPAPI), so a plain copy of
 *    shop.db is useless on another PC. The backup carries the key too, wrapped with a password the owner chooses:
 *    header.wrap = AES-256-GCM of the 32-byte key.
 * v2 (Android app): the database key IS derived from the 4-digit PIN, so there is nothing to unwrap.
 *    header = { v:2, createdAt, kdf:{scrypt N=32768 r=8 p=1, salt}, dbBytes, dbSha256, platform:"android", schemaVersion? }
 *    The payload is a SQLCipher 4 file opened with the raw key: PRAGMA key = "x'<hex>'" (cipher sqlcipher, page 4096).
 *
 * In both versions dbBytes/dbSha256 describe the DATABASE BYTES only (not the header), so the file is checked before it is opened.
 */
const MAGIC = Buffer.from('MSBAK001');
const SCRYPT = { N: 1 << 15, r: 8, p: 1 };
const MAXMEM = 128 * 1024 * 1024;
const CHUNK = 1 << 20;

export interface BackupKdf { name: 'scrypt'; N: number; r: number; p: number; salt: string }

export interface BackupHeaderV1 {
  v: 1; createdAt: string;
  kdf: BackupKdf;
  wrap: { iv: string; tag: string; data: string };
  dbBytes: number; dbSha256: string;
  /** Written by a build that leaves the sync bookkeeping out of the copy (backupSlim.ts). Older builds ignore it:
   *  the file is a complete database either way, so a v1 reader restores it unchanged. */
  slim?: boolean;
}
export interface BackupHeaderV2 {
  v: 2; createdAt: string;
  kdf: BackupKdf;
  dbBytes: number; dbSha256: string;
  platform: 'android';
  /** What the phone says its schema was. A hint only: the real version is MAX(version) in schema_migrations. */
  schemaVersion?: number;
}
export type BackupHeader = BackupHeaderV1 | BackupHeaderV2;
export const isAndroidBackup = (h: BackupHeader): h is BackupHeaderV2 => h.v === 2;

/** Names this program accepts. This program writes backup-*; the Android app writes android-backup-*. */
export const BACKUP_NAME = /^backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.msbak$/;
export const ANDROID_BACKUP_NAME = /^android-backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.msbak$/;
export const ANY_BACKUP_NAME = /^(?:backup|android-backup)-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.msbak$/;

const b64 = (b: Buffer): string => b.toString('base64');
const derive = (secret: string, h: BackupKdf): Buffer =>
  crypto.scryptSync(secret.normalize('NFKC'), Buffer.from(h.salt, 'base64'), 32, { N: h.N, r: h.r, p: h.p, maxmem: MAXMEM });

/** Android PIN: exactly 4 digits. Arabic-Indic (٠-٩) and Persian (۰-۹) digits are accepted; leading zeros are kept. */
export function normalizePin(input: string): string {
  let out = '';
  for (const ch of String(input)) {
    const c = ch.codePointAt(0) ?? 0;
    if (c >= 0x0660 && c <= 0x0669) out += String(c - 0x0660);
    else if (c >= 0x06f0 && c <= 0x06f9) out += String(c - 0x06f0);
    else out += ch;
  }
  return out.trim();
}

/** The Android key: scrypt(NFKC(4-digit PIN), salt, 32) — the same rule the phone uses, so the PIN alone opens the backup. */
export function deriveAndroidKey(kdf: BackupKdf, pin: string): Buffer {
  const clean = normalizePin(pin);
  if (!/^\d{4}$/.test(clean)) throw new AppError('VALIDATION_ERROR', 'الرقم السري يجب أن يكون 4 أرقام', 422);
  return derive(clean, kdf);
}

function eachChunk(file: string, fn: (buf: Buffer) => void): number {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(CHUNK);
    let total = 0;
    for (;;) {
      const n = fs.readSync(fd, buf, 0, CHUNK, null);
      if (n === 0) return total;
      fn(buf.subarray(0, n)); total += n;
    }
  } finally { fs.closeSync(fd); }
}

export interface WriteBackupOptions {
  dbPath: string; outPath: string; key: Buffer; password: string; now?: Date;
  /**
   * Runs on a private copy of the database before it is packed, and is what keeps the sync bookkeeping out of the
   * backup (see core/database/backupSlim.ts). The copy is deleted afterwards; the live database is only read.
   */
  slim?: (copyPath: string) => unknown;
}

/** Writes `outPath` atomically (temp file + rename). The caller must have checkpointed the WAL so shop.db is complete. */
export function writeBackup(a: WriteBackupOptions): BackupHeader {
  if (a.key.length !== 32) throw new AppError('KEY_UNAVAILABLE', 'تعذّر فتح النسخة الاحتياطية.', 500);
  fs.mkdirSync(path.dirname(a.outPath), { recursive: true });
  // A copy we can edit: the backup carries the shop, not this device's sync history.
  const copyPath = `${a.outPath}.db.tmp`;
  let source = a.dbPath;
  if (a.slim) { fs.copyFileSync(a.dbPath, copyPath); a.slim(copyPath); source = copyPath; }
  try {
    return packBackup({ ...a, source });
  } finally { if (source === copyPath) fs.rmSync(copyPath, { force: true }); }
}

function packBackup(a: WriteBackupOptions & { source: string }): BackupHeader {
  const hash = crypto.createHash('sha256');
  const dbBytes = eachChunk(a.source, (b) => hash.update(b));

  const kdf: BackupKdf = { name: 'scrypt', ...SCRYPT, salt: b64(crypto.randomBytes(16)) };
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', derive(a.password, kdf), iv);
  const data = Buffer.concat([cipher.update(a.key), cipher.final()]);
  const header: BackupHeaderV1 = {
    v: 1, createdAt: (a.now ?? new Date()).toISOString(), kdf,
    wrap: { iv: b64(iv), tag: b64(cipher.getAuthTag()), data: b64(data) }, dbBytes, dbSha256: hash.digest('hex'),
    ...(a.slim ? { slim: true } : {}),
  };

  const headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
  const len = Buffer.alloc(4); len.writeUInt32BE(headerBytes.length);
  const tmp = `${a.outPath}.tmp`;
  const out = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(out, Buffer.concat([MAGIC, len, headerBytes]));
    const copied = eachChunk(a.source, (b) => { fs.writeSync(out, b); });
    if (copied !== dbBytes) throw new AppError('INTERNAL_ERROR', 'تغيّرت البيانات أثناء النسخ. أعد المحاولة.', 500);
    fs.fsyncSync(out);
  } catch (e) { fs.closeSync(out); fs.rmSync(tmp, { force: true }); throw e; }
  fs.closeSync(out);
  fs.renameSync(tmp, a.outPath);
  return header;
}

export function readBackupHeader(file: string): { header: BackupHeader; dataOffset: number } {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(12);
    if (fs.readSync(fd, head, 0, 12, 0) < 12 || !head.subarray(0, 8).equals(MAGIC)) throw new AppError('VALIDATION_ERROR', 'الملف ليس نسخة احتياطية صالحة', 422);
    const hlen = head.readUInt32BE(8);
    if (hlen < 2 || hlen > 64 * 1024) throw new AppError('VALIDATION_ERROR', 'النسخة الاحتياطية تالفة.', 422);
    const hb = Buffer.alloc(hlen);
    if (fs.readSync(fd, hb, 0, hlen, 12) < hlen) throw new AppError('VALIDATION_ERROR', 'النسخة الاحتياطية ناقصة', 422);
    let raw: { v?: unknown; kdf?: unknown; wrap?: unknown; dbBytes?: unknown; platform?: unknown };
    try { raw = JSON.parse(hb.toString('utf8')) as typeof raw; } catch { throw new AppError('VALIDATION_ERROR', 'النسخة الاحتياطية تالفة.', 422); }
    const kdf = raw.kdf as BackupKdf | undefined;
    if (!kdf || kdf.name !== 'scrypt' || !Number.isInteger(kdf.N) || !Number.isInteger(kdf.r) || !Number.isInteger(kdf.p)
      || typeof kdf.salt !== 'string' || !Number.isInteger(raw.dbBytes)) {
      throw new AppError('VALIDATION_ERROR', 'إصدار النسخة غير مدعوم', 422);
    }
    if (raw.v === 1 && raw.wrap && typeof (raw.wrap as { iv?: unknown }).iv === 'string') {
      return { header: raw as unknown as BackupHeaderV1, dataOffset: 12 + hlen };
    }
    if (raw.v === 2 && raw.platform === 'android') return { header: raw as unknown as BackupHeaderV2, dataOffset: 12 + hlen };
    throw new AppError('VALIDATION_ERROR', 'إصدار النسخة غير مدعوم', 422);
  } finally { fs.closeSync(fd); }
}

/** Wrong password → AES-GCM authentication fails. */
export function unwrapKey(header: BackupHeaderV1, password: string): Buffer {
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', derive(password, header.kdf), Buffer.from(header.wrap.iv, 'base64'));
    d.setAuthTag(Buffer.from(header.wrap.tag, 'base64'));
    const key = Buffer.concat([d.update(Buffer.from(header.wrap.data, 'base64')), d.final()]);
    if (key.length !== 32) throw new Error('bad key length');
    return key;
  } catch { throw new AppError('VALIDATION_ERROR', 'كلمة مرور النسخة الاحتياطية غير صحيحة', 422); }
}

const damaged = (h: BackupHeader): AppError => (h.v === 2
  ? new AppError('VALIDATION_ERROR', 'الملف تالف أو ناقص. نزّل نسخة الهاتف من جديد.', 422)
  : new AppError('VALIDATION_ERROR', 'النسخة الاحتياطية تالفة أو ناقصة', 422));

/** Checks the password/PIN and the integrity of the database bytes, writes them to `outPath`, and returns the database key. */
export function extractBackup(file: string, password: string, outPath: string): { key: Buffer; header: BackupHeader } {
  const { header, dataOffset } = readBackupHeader(file);
  const key = header.v === 1 ? unwrapKey(header, password) : deriveAndroidKey(header.kdf, password);
  const size = fs.statSync(file).size - dataOffset;
  if (size !== header.dbBytes) throw damaged(header);

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const tmp = `${outPath}.tmp`;
  const hash = crypto.createHash('sha256');
  const inFd = fs.openSync(file, 'r'); const outFd = fs.openSync(tmp, 'w');
  try {
    const buf = Buffer.allocUnsafe(CHUNK);
    let pos = dataOffset;
    for (;;) {
      const n = fs.readSync(inFd, buf, 0, CHUNK, pos);
      if (n === 0) break;
      hash.update(buf.subarray(0, n)); fs.writeSync(outFd, buf, 0, n); pos += n;
    }
    fs.fsyncSync(outFd);
  } finally { fs.closeSync(inFd); fs.closeSync(outFd); }
  if (hash.digest('hex') !== header.dbSha256) { fs.rmSync(tmp, { force: true }); throw damaged(header); }
  fs.renameSync(tmp, outPath);
  return { key, header };
}
