import type { LicenseStatus } from '../../../../shared/types/license';
import { daysBetween, evaluateLicense, LicenseError, localDate, normDevice, verifyLicenseText, type PublicJwk } from './license';

/** Where the license text and the "last time the app ran" marker live (files in the user's data folder, in production). */
export interface LicenseStorage {
  readLicense(): string | null;
  writeLicense(text: string): void;
  readLastSeen(): number | null;
  writeLastSeen(ms: number): void;
}

const PERSIST_EVERY_MS = 10 * 60 * 1000;
/** How far the PC clock may differ from a trusted internet server and still count as «correct». Generous on purpose: a wrong time zone / daylight-saving setting (an hour off, common in Egypt) is not tampering, and licenses are counted in whole days. */
export const ONLINE_CLOCK_TOLERANCE_MS = 3 * 3600 * 1000;

export class LicenseService {
  private text: string | null;
  private lastSeen: number | null;
  private lastPersisted = 0;
  private readonly now: () => Date;

  constructor(private readonly deps: { deviceId: string; storage: LicenseStorage; pub: PublicJwk; now?: () => Date }) {
    this.text = deps.storage.readLicense();
    this.lastSeen = deps.storage.readLastSeen();
    this.now = deps.now ?? (() => new Date());
  }

  get deviceId(): string { return this.deps.deviceId; }

  /** Cheap and side-effect free: safe to call on every API request. */
  status(): LicenseStatus {
    return evaluateLicense({ licenseText: this.text, deviceId: this.deps.deviceId, now: this.now(), lastSeenMs: this.lastSeen, pub: this.deps.pub });
  }

  /** status() + remembers "the app ran at this time" (the clock-rollback check). Called at startup, hourly, on focus and by the status route. */
  refresh(): LicenseStatus {
    const s = this.status();
    if (s.state !== 'clock') {
      const t = this.now().getTime();
      if (this.lastSeen === null || t > this.lastSeen) {
        this.lastSeen = t;
        if (t - this.lastPersisted >= PERSIST_EVERY_MS) { this.persistSeen(t); }
      }
    }
    return s;
  }

  /** Accepts a pasted code: must be genuine, for THIS device, and not already expired. Resets the clock marker (the owner's remedy for a wrongly set clock). */
  activate(input: string): LicenseStatus {
    const v = verifyLicenseText(input, this.deps.pub);
    if (!v.ok) throw new LicenseError(v.reason === 'format' ? 'الكود غير مكتمل أو مكتوب بشكل خاطئ. انسخه كاملًا كما وصلك.' : 'كود التفعيل غير صحيح أو تم تعديله.');
    if (normDevice(v.payload.d) !== normDevice(this.deps.deviceId)) throw new LicenseError('هذا الكود مخصص لجهاز آخر. تأكد أنك أرسلت كود هذا الجهاز.');
    if (daysBetween(localDate(this.now()), v.payload.e) <= 0) throw new LicenseError(`هذا الكود منتهي بتاريخ ${v.payload.e}. اطلب كودًا جديدًا.`);
    this.deps.storage.writeLicense(v.text);
    this.text = v.text;
    this.persistSeen(this.now().getTime());
    this.lastSeen = this.now().getTime();
    return this.status();
  }

  /**
   * Clock-rollback remedy that needs no code. The marker says «the app already ran at a LATER time», so either the clock was set
   * back (cheating) or it was once set forward (and the marker followed it). A trusted server tells them apart: if it agrees with
   * the PC's clock now, the clock is right and the marker is the wrong one, so it is reset. If the PC is offline, or the server
   * disagrees (the clock really is wrong), nothing changes and the app stays read-only. Fetching the time is the caller's job.
   */
  async recoverClock(trustedTime: () => Promise<number | null>): Promise<boolean> {
    if (this.status().state !== 'clock') return false;
    let server: number | null = null;
    try { server = await trustedTime(); } catch { return false; }
    const now = this.now().getTime();
    if (server === null || !Number.isFinite(server) || Math.abs(server - now) > ONLINE_CLOCK_TOLERANCE_MS) return false;
    this.lastSeen = now;
    this.persistSeen(now);
    return true;
  }

  private persistSeen(ms: number): void {
    this.lastPersisted = ms;
    try { this.deps.storage.writeLastSeen(ms); } catch { /* a failed marker write must never stop the app */ }
  }
}

/** The app may open its data (read-only if expired) once a genuine license for this device exists. */
export const hasUsableLicense = (s: LicenseStatus): boolean => s.state === 'active' || s.state === 'expired' || s.state === 'clock';
