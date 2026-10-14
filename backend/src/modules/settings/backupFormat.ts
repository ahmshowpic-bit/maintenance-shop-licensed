import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AppError } from '../../core/errors';

/**
 * Portable backup (.msbak). The database file is ALREADY encrypted with the database key, and that key is sealed to this
 * Windows user (DPAPI) — so a plain copy of shop.db is useless on another PC or after reinstalling Windows.
 * The backup therefore carries the key too, wrapped with a key derived from a password the owner chooses:
 *
 *   "MSBAK001" (8 bytes) | header length (uint32 BE) | header (JSON, UTF-8) | database bytes (as they are on disk)
 *   header = { v, createdAt, kdf:{scrypt N,r,p,salt}, wrap:{iv,tag,data} (AES-256-GCM of the 32-byte key), dbBytes, dbSha256 }
 */
const MAGIC = Buffer.from('MSBAK001');
const SCRYPT = { N: 1 << 15, r: 8, p: 1 };
const MAXMEM = 128 * 1024 * 1024;
const CHUNK = 1 << 20;

export interface BackupHeader {
  v: 1; createdAt: string;
  kdf: { name: 'scrypt'; N: number; r: number; p: number; salt: string };
  wrap: { iv: string; tag: string; data: string };
  dbBytes: number; dbSha256: string;
}

const b64 = (b: Buffer): string => b.toString('base64');
const derive = (password: string, h: BackupHeader['kdf']): Buffer =>
  crypto.scryptSync(password.normalize('NFKC'), Buffer.from(h.salt, 'base64'), 32, { N: h.N, r: h.r, p: h.p, maxmem: MAXMEM });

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

/** Writes `outPath` atomically (temp file + rename). The caller must have checkpointed the WAL so shop.db is complete. */
export function writeBackup(a: { dbPath: string; outPath: string; key: Buffer; password: string; now?: Date }): BackupHeader {
  if (a.key.length !== 32) throw new AppError('KEY_UNAVAILABLE', 'مفتاح قاعدة البيانات غير صالح', 500);
  const hash = crypto.createHash('sha256');
  const dbBytes = eachChunk(a.dbPath, (b) => hash.update(b));

  const kdf: BackupHeader['kdf'] = { name: 'scrypt', ...SCRYPT, salt: b64(crypto.randomBytes(16)) };
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', derive(a.password, kdf), iv);
  const data = Buffer.concat([cipher.update(a.key), cipher.final()]);
  const header: BackupHeader = {
    v: 1, createdAt: (a.now ?? new Date()).toISOString(), kdf,
    wrap: { iv: b64(iv), tag: b64(cipher.getAuthTag()), data: b64(data) }, dbBytes, dbSha256: hash.digest('hex'),
  };

  const headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
  const len = Buffer.alloc(4); len.writeUInt32BE(headerBytes.length);
  const tmp = `${a.outPath}.tmp`;
  fs.mkdirSync(path.dirname(a.outPath), { recursive: true });
  const out = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(out, Buffer.concat([MAGIC, len, headerBytes]));
    const copied = eachChunk(a.dbPath, (b) => { fs.writeSync(out, b); });
    if (copied !== dbBytes) throw new AppError('INTERNAL_ERROR', 'تغيّر ملف قاعدة البيانات أثناء النسخ. أعد المحاولة.', 500);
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
    if (hlen < 2 || hlen > 64 * 1024) throw new AppError('VALIDATION_ERROR', 'رأس النسخة الاحتياطية تالف', 422);
    const hb = Buffer.alloc(hlen);
    if (fs.readSync(fd, hb, 0, hlen, 12) < hlen) throw new AppError('VALIDATION_ERROR', 'النسخة الاحتياطية ناقصة', 422);
    let header: BackupHeader;
    try { header = JSON.parse(hb.toString('utf8')) as BackupHeader; } catch { throw new AppError('VALIDATION_ERROR', 'رأس النسخة الاحتياطية تالف', 422); }
    if (header.v !== 1 || header.kdf?.name !== 'scrypt' || !header.wrap || !Number.isInteger(header.dbBytes)) throw new AppError('VALIDATION_ERROR', 'إصدار النسخة غير مدعوم', 422);
    return { header, dataOffset: 12 + hlen };
  } finally { fs.closeSync(fd); }
}

/** Wrong password → AES-GCM authentication fails. */
export function unwrapKey(header: BackupHeader, password: string): Buffer {
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', derive(password, header.kdf), Buffer.from(header.wrap.iv, 'base64'));
    d.setAuthTag(Buffer.from(header.wrap.tag, 'base64'));
    const key = Buffer.concat([d.update(Buffer.from(header.wrap.data, 'base64')), d.final()]);
    if (key.length !== 32) throw new Error('bad key length');
    return key;
  } catch { throw new AppError('VALIDATION_ERROR', 'كلمة مرور النسخة الاحتياطية غير صحيحة', 422); }
}

/** Checks the password and the integrity of the database bytes, writes them to `outPath`, and returns the database key. */
export function extractBackup(file: string, password: string, outPath: string): { key: Buffer; header: BackupHeader } {
  const { header, dataOffset } = readBackupHeader(file);
  const key = unwrapKey(header, password);
  const size = fs.statSync(file).size - dataOffset;
  if (size !== header.dbBytes) throw new AppError('VALIDATION_ERROR', 'النسخة الاحتياطية تالفة أو ناقصة', 422);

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
  if (hash.digest('hex') !== header.dbSha256) { fs.rmSync(tmp, { force: true }); throw new AppError('VALIDATION_ERROR', 'النسخة الاحتياطية تالفة (فشل فحص السلامة)', 422); }
  fs.renameSync(tmp, outPath);
  return { key, header };
}
