import fs from 'node:fs';
import path from 'node:path';
import type { CloudSecrets } from '../backend/src/modules/settings/cloudBackup.service';

/** Subset of Electron's safeStorage (Windows DPAPI). */
export interface SealLike { isEncryptionAvailable(): boolean; encryptString(s: string): Buffer; decryptString(b: Buffer): string }

/**
 * The Drive backup secrets (refresh token, backup passphrase) in <userData>/cloud.json, each sealed with DPAPI for THIS Windows user.
 * Never in the database (so never inside a backup) and never in the repo.
 */
export class FileCloudSecrets implements CloudSecrets {
  constructor(private readonly file: string, private readonly seal: SealLike) {}

  private read(): Record<string, string> {
    try { return JSON.parse(fs.readFileSync(this.file, 'utf8')) as Record<string, string>; } catch { return {}; }
  }
  private write(o: Record<string, string>): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(o)); fs.renameSync(tmp, this.file);
  }

  get(k: 'pin' | 'refreshToken'): string | undefined {
    const v = this.read()[k];
    if (!v || !this.seal.isEncryptionAvailable()) return undefined;
    try { return this.seal.decryptString(Buffer.from(v, 'base64')); } catch { return undefined; }
  }
  set(k: 'pin' | 'refreshToken', v: string): void {
    if (!this.seal.isEncryptionAvailable()) throw new Error('Windows DPAPI is not available');
    this.write({ ...this.read(), [k]: this.seal.encryptString(v).toString('base64') });
  }
  del(k: 'pin' | 'refreshToken'): void { const o = this.read(); delete o[k]; this.write(o); }
  clear(): void { try { fs.rmSync(this.file, { force: true }); } catch { /* ignore */ } }
}
