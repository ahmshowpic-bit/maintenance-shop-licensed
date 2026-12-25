import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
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
/**
 * v3 (shared with the phone): the payload is the PLAINTEXT database image, gzipped, then AES-256-GCM'd with the
 * password-derived key. Same container, same scrypt parameters, same header fields the phone writes — so either
 * platform can read a file the other wrote. About a third of the size of the encrypted-copy form, because a
 * SQLCipher file is ciphertext and does not compress at all.
 */
export interface BackupHeaderV3 {
  v: 3; createdAt: string;
  kdf: BackupKdf;
  codec: 'gzip';
  wrap: { iv: string; tag: string };
  /** the plaintext database image, before gzip */
  rawBytes: number;
  /** the ciphertext, after gzip */
  dbBytes: number; dbSha256: string;
  platform?: 'pc' | 'android';
  schemaVersion?: number;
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
export type BackupHeader = BackupHeaderV1 | BackupHeaderV2 | BackupHeaderV3;
/** Names this program accepts. This program writes backup-*; the Android app writes android-backup-*. */
export const BACKUP_NAME = /^backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.msbak$/;
export const ANDROID_BACKUP_NAME = /^android-backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.msbak$/;
export const ANY_BACKUP_NAME = /^(?:backup|android-backup)-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.msbak$/;

const b64 = (b: Buffer): string => b.toString('base64');
const derive = (secret: string, h: BackupKdf): Buffer =>
  crypto.scryptSync(secret.normalize('NFKC'), Buffer.from(h.salt, 'base64'), 32, { N: h.N, r: h.r, p: h.p, maxmem: MAXMEM });

/** Arabic-Indic digits (٠-٩) typed on an Arabic keyboard become ASCII, the form the phone and the file use. One helper:
 *  the backup code is checked in three places (the card, the service, a Drive restore) and they must agree exactly. */
export const plainArabicDigits = (v: string): string => v.replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660));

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
  commitPart(a.outPath, (part) => {
    const out = fs.openSync(part, 'w');
    try {
      fs.writeSync(out, Buffer.concat([MAGIC, len, headerBytes]));
      const copied = eachChunk(a.source, (b) => { fs.writeSync(out, b); });
      if (copied !== dbBytes) throw new AppError('INTERNAL_ERROR', 'تغيّرت البيانات أثناء النسخ. أعد المحاولة.', 500);
    } finally { fs.closeSync(out); }
  }, (part, size) => {
    if (size !== 12 + headerBytes.length + dbBytes) throw new AppError('INTERNAL_ERROR', 'النسخة لم تكتمل. أعد المحاولة.', 500);
    const back = readBackupHeader(part).header;
    if (back.dbBytes !== dbBytes || back.dbSha256 !== header.dbSha256) throw new AppError('INTERNAL_ERROR', 'النسخة لم تكتمل. أعد المحاولة.', 500);
  });
  return header;
}

/**
 * Writes a copy under its real name only once it is complete and can be read back.
 *
 * The bytes go to `<out>.part`; the header is then read from that same file and compared with what was written. Only a part
 * that passes is renamed to the real name. A program that dies in the middle of a copy leaves a `.part` behind — which every
 * list and every reader ignores — instead of a half file wearing a backup's name, and the next run packs again from scratch.
 * The same rule holds for the phone's files, so both platforms behave alike.
 *
 * No fsync, on purpose. Flushing a 77 MB file to the platter is seconds of a blocked thread on his machine (more with a
 * virus scanner reading the new file), and it bought nothing these checks do not: a program that is killed leaves the whole
 * file in the operating system's cache, which writes it out; the read-back below already proves the file is complete before
 * it gets a name. What is given up is power-cut durability inside the few seconds after a copy: the OS may not have written
 * all of its cache when the power goes, so the NEWEST file can come out short. The restore path covers exactly that case —
 * it re-reads the header, checks the payload size and the sha256 of the bytes against it, and refuses a file that does not
 * match with «النسخة الاحتياطية تالفة أو ناقصة» instead of restoring half a shop. The previous copy and the copy on Drive
 * are untouched, and the next run writes a new one, so the cost of a power cut here is one unusable newest copy that says so.
 */
function commitPart(outPath: string, write: (part: string) => void, check: (part: string, size: number) => void): void {
  const part = `${outPath}.part`;
  try {
    write(part);
    check(part, fs.statSync(part).size);
    fs.renameSync(part, outPath);
  } catch (e) { fs.rmSync(part, { force: true }); throw e; }
}

/**
 * Deletes half-written copies (`*.part`, `*.tmp`) an earlier run left in a backups or staging folder. Only files older than
 * `maxAgeMs`, so a copy another part of the program is writing right now is never touched. Returns how many were removed.
 */
export function sweepBackupParts(dir: string, maxAgeMs = 3_600_000, now = Date.now()): number {
  let removed = 0;
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return 0; }
  for (const n of names) {
    if (!n.endsWith('.part') && !n.endsWith('.tmp')) continue;
    const f = path.join(dir, n);
    try { if (now - fs.statSync(f).mtimeMs >= maxAgeMs) { fs.rmSync(f, { force: true }); removed++; } } catch { /* gone already */ }
  }
  return removed;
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
    const v3 = raw as unknown as BackupHeaderV3;
    if (v3.v === 3 && v3.codec === 'gzip' && v3.wrap && typeof v3.wrap.iv === 'string' && Number.isInteger(v3.rawBytes)) {
      return { header: v3, dataOffset: 12 + hlen };
    }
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

/**
 * Checks the password/PIN and the integrity of the database bytes, writes them to `outPath`, and returns the database key.
 *
 * A v3 file carries a PLAINTEXT image, so there is no key inside it: `key` is null and the caller must give the staged
 * copy a key of this device's own before it is used (see restore.ts).
 */
export function extractBackup(file: string, password: string, outPath: string): { key: Buffer | null; header: BackupHeader } {
  const { header, dataOffset } = readBackupHeader(file);
  if (header.v === 3) { extractV3(file, header, password, outPath); return { key: null, header }; }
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

/** v3 payload: ciphertext of the gzipped plaintext image. */
function extractV3(file: string, header: BackupHeaderV3, password: string, outPath: string): void {
  const size = fs.statSync(file).size - (12 + Buffer.byteLength(JSON.stringify(header)));
  if (size !== header.dbBytes) throw new AppError('VALIDATION_ERROR', 'النسخة الاحتياطية تالفة أو ناقصة', 422);
  const cipher = fs.readFileSync(file).subarray(12 + Buffer.byteLength(JSON.stringify(header)));
  if (crypto.createHash('sha256').update(cipher).digest('hex') !== header.dbSha256) {
    throw new AppError('VALIDATION_ERROR', 'النسخة الاحتياطية تالفة (فشل فحص السلامة)', 422);
  }
  let plain: Buffer;
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', derive(password, header.kdf), Buffer.from(header.wrap.iv, 'base64'));
    d.setAuthTag(Buffer.from(header.wrap.tag, 'base64'));
    plain = zlib.gunzipSync(Buffer.concat([d.update(cipher), d.final()]));
  } catch { throw new AppError('VALIDATION_ERROR', 'كلمة مرور النسخة الاحتياطية غير صحيحة', 422); }
  if (plain.length !== header.rawBytes) throw new AppError('VALIDATION_ERROR', 'النسخة الاحتياطية تالفة (فشل فحص السلامة)', 422);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const tmp = `${outPath}.tmp`;
  fs.writeFileSync(tmp, plain);
  fs.renameSync(tmp, outPath);
}

/**
 * Writes a v3 .msbak: the copy is slimmed (backupSlim.ts), turned into a PLAINTEXT image, gzipped and then encrypted
 * with the password-derived key. Byte-compatible with the phone's writer.
 */
export function writeBackupV3(a: WriteBackupOptions): BackupHeaderV3 {
  fs.mkdirSync(path.dirname(a.outPath), { recursive: true });
  const imagePath = `${a.outPath}.db.tmp`;
  fs.copyFileSync(a.dbPath, imagePath);
  let plain: Buffer;
  try {
    if (a.slim) a.slim(imagePath);
    else throw new AppError('INTERNAL_ERROR', 'v3 needs a plaintext image', 500);
    plain = fs.readFileSync(imagePath);
  } finally { fs.rmSync(imagePath, { force: true }); }
  const packed = zlib.gzipSync(plain, { level: 9 });
  const kdf: BackupKdf = { name: 'scrypt', ...SCRYPT, salt: b64(crypto.randomBytes(16)) };
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', derive(a.password, kdf), iv);
  const body = Buffer.concat([cipher.update(packed), cipher.final()]);
  const header: BackupHeaderV3 = {
    v: 3, createdAt: (a.now ?? new Date()).toISOString(), kdf, codec: 'gzip',
    wrap: { iv: b64(iv), tag: b64(cipher.getAuthTag()) },
    rawBytes: plain.length, dbBytes: body.length,
    dbSha256: crypto.createHash('sha256').update(body).digest('hex'),
    platform: 'pc', slim: true,
  };
  const headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
  const len = Buffer.alloc(4); len.writeUInt32BE(headerBytes.length);
  const whole = Buffer.concat([MAGIC, len, headerBytes, body]);
  commitPart(a.outPath, (part) => { fs.writeFileSync(part, whole); }, (part, size) => {
    if (size !== whole.length) throw new AppError('INTERNAL_ERROR', 'النسخة لم تكتمل. أعد المحاولة.', 500);
    const back = readBackupHeader(part).header;
    if (back.v !== 3 || back.dbBytes !== header.dbBytes || back.dbSha256 !== header.dbSha256) throw new AppError('INTERNAL_ERROR', 'النسخة لم تكتمل. أعد المحاولة.', 500);
  });
  return header;
}
