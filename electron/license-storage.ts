import fs from 'node:fs';
import path from 'node:path';
import type { SafeStorage } from 'electron';
import type { MarkerSlot, SeenMarker } from '../backend/src/core/license/license';
import type { LicenseStorage } from '../backend/src/core/license/licenseService';

type Seal = Pick<SafeStorage, 'isEncryptionAvailable' | 'encryptString' | 'decryptString'>;

function writeAtomic(file: string, data: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, data, 'utf8');
  fs.renameSync(tmp, file);
}

const isMarker = (o: unknown): o is SeenMarker => {
  const m = o as Partial<SeenMarker> | null;
  return !!m && typeof m === 'object' && Number.isFinite(m.ms) && Number.isInteger(m.counter) && (m.counter as number) >= 0
    && typeof m.licenseHash === 'string' && /^[0-9a-f]{64}$/.test(m.licenseHash)
    && (m.k === undefined || (Number.isInteger(m.k) && (m.k as number) >= 0));   // k absent only in markers sealed before it existed
};

/**
 * license.json, license.seen and license.state.json live in the user data folder, OUTSIDE data/ and data-demo/:
 * they apply to both profiles and restoring a database backup never touches them.
 *
 * The "last seen" marker {ms, counter, licenseHash} is sealed with Windows DPAPI in THREE slots: license.seen, a
 * second state file, and a field embedded in license.json. Deleting, corrupting or rolling back any one slot
 * disagrees with the other two and the app goes view-only (evaluateMarkers). The old single plain-ms marker in
 * license.seen is read as `legacy` and seeded into all three slots on first refresh.
 *
 * On tamper evidence the license is quarantined: the `license` field is removed from license.json and the text
 * is kept only as a DPAPI-sealed `quarantined` field in the same file, so no usable license remains on disk
 * while the embedded marker slot (and the other two slots) stay exactly as found. Only LicenseService may
 * restore it (trusted-time agreement) or replace it (a valid code entered by the owner, which clears it).
 */
export class FileLicenseStorage implements LicenseStorage {
  private readonly licenseFile: string;
  private readonly seenFile: string;
  private readonly stateFile: string;
  constructor(dir: string, private readonly seal: Seal) {
    this.licenseFile = path.join(dir, 'license.json');
    this.seenFile = path.join(dir, 'license.seen');
    this.stateFile = path.join(dir, 'license.state.json');
  }

  private readJson(file: string): { found: boolean; value?: unknown } {
    try {
      return { found: true, value: JSON.parse(fs.readFileSync(file, 'utf8')) as unknown };
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'ENOENT' ? { found: false } : { found: true, value: undefined };
    }
  }

  readLicense(): string | null {
    const { value } = this.readJson(this.licenseFile);
    const o = value as { license?: unknown } | undefined;
    return o && typeof o.license === 'string' ? o.license : null;
  }
  writeLicense(text: string): void {
    // Keep the embedded marker slot: a crash before writeMarkers then leaves a consistent old set, not a missing slot.
    // Any quarantined copy is dropped: a license the owner just entered (or a trusted-time restore) supersedes it.
    const { value } = this.readJson(this.licenseFile);
    const seen = (value as { seen?: unknown } | undefined)?.seen;
    writeAtomic(this.licenseFile, JSON.stringify(seen === undefined ? { license: text } : { license: text, seen }));
  }

  private sealText(text: string): { enc: boolean; v: string } {
    return this.seal.isEncryptionAvailable()
      ? { enc: true, v: this.seal.encryptString(text).toString('base64') }
      : { enc: false, v: text };
  }
  private unsealText(rec: unknown): string | null {
    const o = rec as { enc?: unknown; v?: unknown } | null;
    if (!o || typeof o !== 'object' || typeof o.v !== 'string') return null;
    try {
      if (o.enc === true) return this.seal.decryptString(Buffer.from(o.v, 'base64'));
      // Plain text is only accepted when DPAPI is unavailable on this machine, same rule as the marker slots.
      return o.enc === false && !this.seal.isEncryptionAvailable() ? o.v : null;
    } catch { return null; }
  }

  quarantineLicense(): void {
    const { found, value } = this.readJson(this.licenseFile);
    const o = (found && value && typeof value === 'object' ? value : {}) as { license?: unknown; seen?: unknown; quarantined?: unknown };
    if (typeof o.license !== 'string') return;   // nothing usable to wipe; an existing quarantine copy stays
    // One atomic rename: usable license out, sealed quarantine in, embedded marker slot preserved as found.
    const next: Record<string, unknown> = { quarantined: this.sealText(o.license) };
    if (o.seen !== undefined) next.seen = o.seen;
    writeAtomic(this.licenseFile, JSON.stringify(next));
  }
  readQuarantinedLicense(): string | null {
    const { value } = this.readJson(this.licenseFile);
    return this.unsealText((value as { quarantined?: unknown } | undefined)?.quarantined);
  }

  /** mtime+size of the three files: cheap enough for the API guard to poll on every request. */
  stamp(): string {
    return [this.licenseFile, this.seenFile, this.stateFile].map((f) => {
      try { const s = fs.statSync(f); return `${s.mtimeMs}:${s.size}`; } catch { return '-'; }
    }).join('|');
  }

  /** One sealed slot record ({enc, v}) as found. Plain text is only accepted when DPAPI is unavailable on this machine; otherwise it is tampering. */
  private readSlot(rec: unknown, legacyOk: boolean): MarkerSlot {
    if (rec === undefined) return { state: 'missing' };
    const o = rec as { enc?: unknown; v?: unknown } | null;
    if (!o || typeof o !== 'object') return { state: 'invalid' };
    try {
      if (o.enc === true && typeof o.v === 'string') {
        const plain = this.seal.decryptString(Buffer.from(o.v, 'base64'));
        try {
          const parsed = JSON.parse(plain) as unknown;
          if (isMarker(parsed)) return { state: 'ok', marker: parsed };
          return legacyOk && typeof parsed === 'number' && Number.isFinite(parsed) ? { state: 'legacy', ms: parsed } : { state: 'invalid' };
        } catch {
          const n = Number(plain);   // legacy marker: the sealed value was just the ms number
          return legacyOk && Number.isFinite(n) ? { state: 'legacy', ms: n } : { state: 'invalid' };
        }
      }
      if (o.enc === false && !this.seal.isEncryptionAvailable()) {
        if (isMarker(o.v)) return { state: 'ok', marker: { ...o.v, k: o.v.k ?? 0 } };
        return legacyOk && typeof o.v === 'number' && Number.isFinite(o.v) ? { state: 'legacy', ms: o.v } : { state: 'invalid' };
      }
      return { state: 'invalid' };
    } catch { return { state: 'invalid' }; }
  }

  readMarkers(): MarkerSlot[] {
    const seen = this.readJson(this.seenFile);
    const state = this.readJson(this.stateFile);
    const lic = this.readJson(this.licenseFile);
    const embedded = lic.found ? (lic.value as { seen?: unknown } | undefined)?.seen : undefined;
    return [
      seen.found ? this.readSlot(seen.value, true) : { state: 'missing' },
      state.found ? this.readSlot(state.value, false) : { state: 'missing' },
      // license.json itself unreadable/absent: readLicense() is null too, so there is no license to protect.
      lic.found && lic.value !== undefined ? this.readSlot(embedded, false) : { state: 'missing' },
    ];
  }

  writeMarkers(marker: SeenMarker): void {
    const rec = this.seal.isEncryptionAvailable()
      ? { enc: true, v: this.seal.encryptString(JSON.stringify(marker)).toString('base64') }
      : { enc: false, v: marker };
    const data = JSON.stringify(rec);
    const errors: unknown[] = [];
    const attempt = (write: () => void): void => { try { write(); } catch (e) { errors.push(e); } };
    attempt(() => writeAtomic(this.seenFile, data));
    attempt(() => writeAtomic(this.stateFile, data));
    attempt(() => {
      const { value } = this.readJson(this.licenseFile);
      const o = value as { license?: unknown; quarantined?: unknown } | undefined;
      // Preserve a quarantine copy and never resurrect a usable license from a marker write.
      const next: Record<string, unknown> = { license: typeof o?.license === 'string' ? o.license : null, seen: rec };
      if (o?.quarantined !== undefined) next.quarantined = o.quarantined;
      writeAtomic(this.licenseFile, JSON.stringify(next));
    });
    if (errors.length > 0) throw errors[0];
  }
}
