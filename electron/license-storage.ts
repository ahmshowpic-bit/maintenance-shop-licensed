import fs from 'node:fs';
import path from 'node:path';
import type { SafeStorage } from 'electron';
import type { LicenseStorage } from '../backend/src/core/license/licenseService';

type Seal = Pick<SafeStorage, 'isEncryptionAvailable' | 'encryptString' | 'decryptString'>;

function writeAtomic(file: string, data: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, data, 'utf8');
  fs.renameSync(tmp, file);
}

/**
 * license.json and license.seen live in the user data folder, OUTSIDE data/ and data-demo/: they apply to both profiles
 * and restoring a database backup never touches them. The "last seen" clock marker is sealed with Windows DPAPI.
 */
export class FileLicenseStorage implements LicenseStorage {
  private readonly licenseFile: string;
  private readonly seenFile: string;
  constructor(dir: string, private readonly seal: Seal) {
    this.licenseFile = path.join(dir, 'license.json');
    this.seenFile = path.join(dir, 'license.seen');
  }

  readLicense(): string | null {
    try {
      const o = JSON.parse(fs.readFileSync(this.licenseFile, 'utf8')) as { license?: unknown };
      return typeof o.license === 'string' ? o.license : null;
    } catch { return null; }
  }
  writeLicense(text: string): void { writeAtomic(this.licenseFile, JSON.stringify({ license: text })); }

  readLastSeen(): number | null {
    try {
      const o = JSON.parse(fs.readFileSync(this.seenFile, 'utf8')) as { enc?: boolean; v?: unknown };
      if (o.enc && typeof o.v === 'string') {
        const n = Number(this.seal.decryptString(Buffer.from(o.v, 'base64')));
        return Number.isFinite(n) ? n : null;
      }
      // A plain-text marker is only accepted when DPAPI is unavailable on this machine; otherwise it is treated as tampered and ignored.
      if (this.seal.isEncryptionAvailable()) return null;
      return typeof o.v === 'number' && Number.isFinite(o.v) ? o.v : null;
    } catch { return null; }
  }
  writeLastSeen(ms: number): void {
    const rec = this.seal.isEncryptionAvailable()
      ? { enc: true, v: this.seal.encryptString(String(ms)).toString('base64') }
      : { enc: false, v: ms };
    writeAtomic(this.seenFile, JSON.stringify(rec));
  }
}
