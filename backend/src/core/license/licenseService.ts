import type { LicenseStatus } from '../../../../shared/types/license';
import {
  assertLicenseKeyIntegrity, CLOCK_TOLERANCE_MS, daysBetween, entitlementOfGate, evaluateLicense, evaluateMarkers, LicenseError,
  featuresOf, licenseHashOf, licenseMatchesDevice, localDate, planOf, verifyLicenseText,
  type LicenseFeature, type LicenseGateName, type LicensePayload, type MarkerSlot, type PublicJwk, type SeenMarker,
} from './license';
import { LICENSE_PUBLIC_KEY } from './publicKey';

/**
 * Where the license text and the "last time the app ran" markers live (files in the user's data folder, in production).
 * The marker is sealed in three slots; readMarkers reports each slot as found (missing/invalid/legacy/ok) so the
 * service can tell a deleted or corrupted slot from a fresh install. writeMarkers rewrites every slot.
 *
 * Fail-closed quarantine: on tamper evidence the stored license is moved OUT of usable storage
 * (quarantineLicense) — readLicense() then returns null and nothing in the app can use it — while the sealed
 * markers (and the max activation number inside them) are preserved exactly as found. The quarantined copy is
 * sealed too, and only this service may restore it, after trusted-time agreement (recoverClock) proves it is
 * still a genuine, unexpired, newest code for this device. writeLicense (a valid code entered by the owner)
 * clears the quarantine. Shop data and backups live elsewhere and are never touched here.
 */
export interface LicenseStorage {
  readLicense(): string | null;
  writeLicense(text: string): void;
  readMarkers(): MarkerSlot[];
  writeMarkers(marker: SeenMarker): void;
  /** Move any usable license into sealed quarantine (idempotent; markers untouched). */
  quarantineLicense(): void;
  readQuarantinedLicense(): string | null;
  /** Cheap change stamp over license+marker storage, so the guard path can re-evaluate markers only when something changed. */
  stamp(): string;
}

/** In-memory storage for tests and dev runs: three slots, same rules as the file storage. */
export class MemoryLicenseStorage implements LicenseStorage {
  license: string | null = null;
  quarantined: string | null = null;
  slots: MarkerSlot[] = [{ state: 'missing' }, { state: 'missing' }, { state: 'missing' }];
  readLicense(): string | null { return this.license; }
  writeLicense(text: string): void { this.license = text; this.quarantined = null; }
  readMarkers(): MarkerSlot[] { return this.slots.map((s) => (s.state === 'ok' ? { state: 'ok', marker: { ...s.marker } } : { ...s })); }
  writeMarkers(marker: SeenMarker): void { this.slots = this.slots.map(() => ({ state: 'ok', marker: { ...marker } })); }
  quarantineLicense(): void { if (this.license !== null) { this.quarantined = this.license; this.license = null; } }
  readQuarantinedLicense(): string | null { return this.quarantined; }
  stamp(): string { return JSON.stringify([this.license, this.quarantined, this.slots]); }
}

const PERSIST_EVERY_MS = 10 * 60 * 1000;
/** How far the PC clock may differ from a trusted internet server and still count as «correct». Generous on purpose: a wrong time zone / daylight-saving setting (an hour off, common in Egypt) is not tampering, and licenses are counted in whole days. */
export const ONLINE_CLOCK_TOLERANCE_MS = 3 * 3600 * 1000;

const MSG_MARKER = 'تعذّر التحقق من سلامة بيانات التفعيل على هذا الجهاز. البرنامج في وضع العرض فقط. صحّح تاريخ الجهاز ووقته، ثم أعد إدخال كود التفعيل من الإعدادات أو تواصل مع الدعم.';
const MSG_EDITED = 'تعذّر التحقق من سلامة كود التفعيل المحفوظ على هذا الجهاز. البرنامج في وضع العرض فقط. أدخل كود تفعيل صحيحًا من الإعدادات أو تواصل مع الدعم.';
const MSG_OLDER = 'كود التفعيل المحفوظ أقدم من آخر كود تم تفعيله على هذا الجهاز. البرنامج في وضع العرض فقط. أدخل أحدث كود تفعيل من الإعدادات.';
const MSG_MISSING = 'تعذّر العثور على كود التفعيل المحفوظ على هذا الجهاز. البرنامج في وضع العرض فقط. أعد إدخال كود التفعيل من الإعدادات أو تواصل مع الدعم.';
const MSG_HARDWARE = 'تغيّرت مكوّنات هذا الجهاز، فلم يعد ترخيص مدى الحياة المحفوظ صالحًا له. البرنامج في وضع العرض فقط. يلزم اشتراك جديد لهذا الجهاز، أو تواصل مع الدعم.';

export class LicenseService {
  private text: string | null = null;
  private lastSeen: number | null = null;
  private counter = 0;
  private tampered = false;
  private needsSeed = false;
  /** Highest activation number ever seen here (sealed in the markers): older codes are refused. */
  private maxK = 0;
  private licenseK: number | null = null;
  /** Tamper evidence was found and the license was wiped from usable storage: view-only until a recovery path below succeeds. Sticky across restarts (the quarantined copy / surviving markers prove a prior activation). */
  private quarantinedFlag = false;
  private quarantineMessage = MSG_MARKER;
  private quarantinePlan: 'lifetime' | 'term' | null = null;
  private lastStamp: string | null = null;
  /** A trusted server said the real time is well ahead of this PC's clock: view-only until the clock is corrected. In memory only — the markers still bind after a restart, and going online again re-detects it. */
  private trustedAhead = false;
  private lastPersisted = 0;
  private pending: SeenMarker | null = null;
  private readonly now: () => Date;

  constructor(private readonly deps: {
    deviceId: string;
    /** Hardware fingerprint hash for lifetime binding (null when no genuine serials could be read). */
    hardwareId?: string | null;
    storage: LicenseStorage; pub: PublicJwk; now?: () => Date;
    /** Session keys the caller can reach (staff sessions, sync session) are wiped when quarantine is entered. At startup none exist yet; the caller must then not create them while `quarantined`. */
    onQuarantine?: () => void;
    /** A recovery path succeeded: the caller may restore the sessions it wiped. */
    onRecover?: () => void;
  }) {
    if (deps.pub === LICENSE_PUBLIC_KEY) assertLicenseKeyIntegrity(deps.pub);
    this.now = deps.now ?? (() => new Date());
    this.recheck();
  }

  get deviceId(): string { return this.deps.deviceId; }
  get hardwareId(): string | null { return this.deps.hardwareId ?? null; }
  private matches(payload: LicensePayload): boolean {
    return licenseMatchesDevice(payload, this.deps.deviceId, this.hardwareId);
  }
  /**
   * Is this feature included in the usable stored license? Legacy licenses include all. A quarantined,
   * missing, edited or other-device license includes none. Expiry/clock do not remove features (the app is
   * view-only then, and included reports/shortages stay readable); the guard still blocks writes.
   */
  hasFeature(feature: LicenseFeature): boolean {
    if (this.quarantinedFlag || !this.text) return false;
    const v = verifyLicenseText(this.text, this.deps.pub);
    return v.ok && this.matches(v.payload) && featuresOf(v.payload).includes(feature);
  }
  /** Internal gate check: maintenance/staff open with repairs, profits with reports (see GATE_ENTITLEMENT). */
  hasGate(gate: LicenseGateName): boolean {
    return this.hasFeature(entitlementOfGate(gate));
  }
  get quarantined(): boolean { return this.quarantinedFlag; }

  /**
   * Re-read license + markers from storage and judge them again. This is the distributed integrity check:
   * the constructor runs it, refresh() runs it, and the API guard runs recheckIfChanged() on every request.
   * Tamper evidence (a marker slot invalid/missing/disagreeing beyond crash tolerance, an edited or
   * other-device stored license, an older-k swap, or a license gone while markers/quarantine prove a prior
   * activation) quarantines the license immediately. Crash-tolerance disagreement and legacy seeding are
   * NOT tampering and never quarantine (evaluateMarkers decides). A plain clock rollback or an expired
   * license is not tampering either: the license stays usable-storage, view-only by status alone.
   */
  recheck(): boolean {
    const storage = this.deps.storage;
    const text = storage.readLicense();
    const slots = storage.readMarkers();
    const quarantinedText = storage.readQuarantinedLicense();
    const verdict = evaluateMarkers(slots, text);
    // Never let a re-read move the references backwards: in-memory lastSeen may be ahead of the last persist.
    if (verdict.maxMs !== null) this.lastSeen = Math.max(this.lastSeen ?? verdict.maxMs, verdict.maxMs);
    this.counter = Math.max(this.counter, verdict.maxCounter);
    const current = text ? verifyLicenseText(text, this.deps.pub) : null;
    const held = quarantinedText ? verifyLicenseText(quarantinedText, this.deps.pub) : null;
    // Only a code issued for THIS device may raise maxK: a swapped-in other-device code must not poison it.
    const ownK = (v: typeof current) => (v?.ok && this.matches(v.payload) ? v.payload.k : 0);
    this.maxK = Math.max(this.maxK, verdict.maxK, ownK(current), ownK(held));

    let reason: string | null = null;
    if (text !== null) {
      if (verdict.tampered) reason = MSG_MARKER;
      else if (!current?.ok) reason = MSG_EDITED;                                   // stored license edited / forged
      else if (!this.matches(current.payload)) reason = planOf(current.payload) === 'lifetime' ? MSG_HARDWARE : MSG_EDITED;   // swapped in, or hardware changed under a lifetime license
      else if (current.payload.k < verdict.maxK) reason = MSG_OLDER;                // older code swapped back in
      else if (this.quarantinedFlag || quarantinedText !== null) reason = this.quarantineMessage;   // a license (re)appeared in usable storage while quarantined — legit writes never leave both fields, so this was edited in by hand; only activate()/recoverClock() may restore one
    } else if (quarantinedText !== null || slots.some((s) => s.state === 'ok' || s.state === 'legacy')) {
      // No usable license, but this device was activated before (quarantine copy or surviving markers):
      // the license was wiped/deleted. Stay view-only; a fresh install has neither and stays 'none'.
      // The message is re-derived from the quarantined copy so it survives restarts.
      reason = quarantinedText === null ? MSG_MISSING
        : !held?.ok ? MSG_EDITED
        : !this.matches(held.payload) ? (planOf(held.payload) === 'lifetime' ? MSG_HARDWARE : MSG_EDITED)
        : held.payload.k < this.maxK ? MSG_OLDER
        : MSG_MARKER;
    }

    if (reason !== null) {
      const heldPayload = current?.ok ? current.payload : held?.ok ? held.payload : null;
      this.quarantinePlan = heldPayload ? planOf(heldPayload) : null;
      this.enterQuarantine(reason, text !== null);
    } else {
      this.text = text;
      this.licenseK = current?.ok ? current.payload.k : null;
      this.tampered = false;
      this.needsSeed = verdict.needsSeed;
    }
    this.lastStamp = this.safeStamp();
    return this.quarantinedFlag;
  }

  /** Guard-path check: full marker evaluation only when the storage stamp changed (three stats in production). */
  recheckIfChanged(): boolean {
    if (this.safeStamp() === this.lastStamp) return this.quarantinedFlag;
    return this.recheck();
  }

  private safeStamp(): string | null {
    try { return this.deps.storage.stamp(); } catch { return null; }
  }

  private enterQuarantine(message: string, wipeUsable: boolean): void {
    const transition = !this.quarantinedFlag;
    this.quarantinedFlag = true;
    this.quarantineMessage = message;
    this.tampered = true;
    this.needsSeed = false;
    this.text = null;                       // unusable in this process even if the storage wipe below fails
    this.licenseK = null;
    if (wipeUsable) {
      try { this.deps.storage.quarantineLicense(); } catch { /* retried on the next recheck: the license is still in storage and the stamp still differs */ }
    }
    if (transition || wipeUsable) {
      try { this.deps.onQuarantine?.(); } catch { /* wiping sessions must never crash the app */ }
    }
  }

  private leaveQuarantine(): void {
    const was = this.quarantinedFlag;
    this.quarantinedFlag = false;
    this.tampered = false;
    this.trustedAhead = false;
    this.needsSeed = false;
    if (was) { try { this.deps.onRecover?.(); } catch { /* restoring sessions must never block recovery */ } }
  }

  /** Cheap and side-effect free: safe to call on every API request (the signature is re-verified each time). The guard re-checks storage first. */
  status(): LicenseStatus {
    if (this.quarantinedFlag) {
      return {
        deviceId: this.deps.deviceId, hardwareId: this.hardwareId, plan: this.quarantinePlan, features: [],
        owner: null, expiresAt: null, daysLeft: null,
        activations: this.maxK > 0 ? this.maxK : null, state: 'clock', message: this.quarantineMessage,
      };
    }
    return evaluateLicense({
      licenseText: this.text, deviceId: this.deps.deviceId, hardwareId: this.hardwareId, now: this.now(), lastSeenMs: this.lastSeen,
      pub: this.deps.pub, tampered: this.tampered || this.trustedAhead, maxActivations: this.maxK,
    });
  }

  /** status() + remembers "the app ran at this time" in all three marker slots. Called at startup, hourly, on focus and by the status route. */
  refresh(): LicenseStatus {
    this.recheck();
    const s = this.status();
    if ((s.state !== 'active' && s.state !== 'expired') || !this.text) return s;   // never advance/repair markers while the license or clock is in doubt
    const t = this.now().getTime();
    if (this.needsSeed) {
      // Legacy single marker (or a set sealed for a previous license text): seed every slot now, keeping the
      // newest known time so seeding can never move the rollback reference backwards.
      this.needsSeed = false;
      this.persist({ ms: Math.max(t, this.lastSeen ?? t), counter: this.counter + 1, licenseHash: licenseHashOf(this.text), k: this.maxK });
      return this.status();
    }
    if (this.pending) { this.persist(this.pending); return this.status(); }   // retry a failed slot write, same counter
    if (this.lastSeen === null || t > this.lastSeen) {
      this.lastSeen = t;
      if (t - this.lastPersisted >= PERSIST_EVERY_MS) {
        this.persist({ ms: t, counter: this.counter + 1, licenseHash: licenseHashOf(this.text), k: this.maxK });
      }
    }
    return s;
  }

  /**
   * Accepts a pasted code: must be genuine, for THIS device, unexpired, and not older than the sealed maxK.
   * This is one of only two recoveries from quarantine (the other is trusted-time agreement in recoverClock):
   * a valid code is the owner's remedy for tampered markers — but only once the clock is no longer behind
   * the last recorded use (now >= maxMarker - tolerance), so a code can never be used to bless a rolled-back
   * clock. With no prior license/markers there is nothing to bless. A refused code changes nothing:
   * the quarantine and the sealed markers stay exactly as found.
   */
  activate(input: string): LicenseStatus {
    const v = verifyLicenseText(input, this.deps.pub);
    if (!v.ok) throw new LicenseError(v.reason === 'format' ? 'الكود غير مكتمل أو مكتوب بشكل خاطئ. انسخه كاملًا كما وصلك.' : 'كود التفعيل غير صحيح أو تم تعديله.');
    if (!this.matches(v.payload)) {
      throw new LicenseError(planOf(v.payload) === 'lifetime'
        ? (this.hardwareId
          ? 'هذا الترخيص مدى الحياة مخصص لجهاز آخر، أو تغيّرت مكوّنات هذا الجهاز. يلزم اشتراك جديد لهذا الجهاز.'
          : 'تعذّر التحقق من مكوّنات هذا الجهاز لتفعيل ترخيص مدى الحياة. تواصل مع الدعم.')
        : 'هذا الكود مخصص لجهاز آخر. تأكد أنك أرسلت كود هذا الجهاز.');
    }
    if (planOf(v.payload) !== 'lifetime' && daysBetween(localDate(this.now()), v.payload.e) <= 0) throw new LicenseError(`هذا الكود منتهي بتاريخ ${v.payload.e}. اطلب كودًا جديدًا.`);
    if (v.payload.k < this.maxK) throw new LicenseError('هذا الكود أقدم من آخر كود تم تفعيله على هذا الجهاز. أدخل أحدث كود تفعيل وصلك.');
    const t = this.now().getTime();
    if (this.lastSeen !== null && t < this.lastSeen - CLOCK_TOLERANCE_MS) {
      throw new LicenseError('تاريخ الجهاز أقدم من آخر استخدام مسجّل للبرنامج. صحّح التاريخ والوقت في إعدادات الجهاز ثم أعد إدخال الكود.');
    }
    this.deps.storage.writeLicense(v.text);   // also clears any quarantine copy
    this.text = v.text;
    this.licenseK = v.payload.k;
    this.maxK = Math.max(this.maxK, v.payload.k);
    this.leaveQuarantine();
    this.persist({ ms: Math.max(t, this.lastSeen ?? t), counter: this.counter + 1, licenseHash: licenseHashOf(v.text), k: this.maxK });
    this.lastStamp = this.safeStamp();
    return this.status();
  }

  /**
   * Clock-rollback remedy that needs no code. The marker says «the app already ran at a LATER time», so either the clock was set
   * back (cheating) or it was once set forward (and the marker followed it). A trusted server tells them apart: if it agrees with
   * the PC's clock now, the clock is right and the marker is the wrong one, so every slot is re-sealed. The same agreement is the
   * second recovery from quarantine: the quarantined license is restored ONLY if it is still genuine, for this device, unexpired
   * and not older than the sealed maxK — an edited, expired or older-k quarantined copy is never restored and the markers are
   * not re-sealed for it. If the PC is offline, or the server disagrees (the clock really is wrong), nothing changes and the app
   * stays read-only. Fetching the time is the caller's job.
   */
  async recoverClock(trustedTime: () => Promise<number | null>): Promise<boolean> {
    if (this.status().state !== 'clock') return false;
    if (!this.quarantinedFlag && !this.text) return false;
    const server = await this.fetchTrusted(trustedTime);
    const now = this.now().getTime();
    if (server === null || Math.abs(server - now) > ONLINE_CLOCK_TOLERANCE_MS) return false;
    let restore = this.text;
    if (this.quarantinedFlag) {
      const held = this.deps.storage.readQuarantinedLicense();
      const v = held ? verifyLicenseText(held, this.deps.pub) : null;
      if (!held || !v?.ok) return false;
      if (!this.matches(v.payload)) return false;
      if (v.payload.k < this.maxK) return false;
      if (planOf(v.payload) !== 'lifetime' && daysBetween(localDate(this.now()), v.payload.e) <= 0) return false;
      restore = held;
      this.deps.storage.writeLicense(held);   // back into usable storage, quarantine cleared
      this.text = held;
      this.licenseK = v.payload.k;
      this.maxK = Math.max(this.maxK, v.payload.k);
    }
    if (!restore) return false;
    this.leaveQuarantine();
    this.persist({ ms: now, counter: this.counter + 1, licenseHash: licenseHashOf(restore), k: this.maxK });
    this.lastStamp = this.safeStamp();
    return true;
  }

  /**
   * Opportunistic trusted-time check for a normally-running app (startup / hourly, only when online — never required).
   * If the server's time is well AHEAD of this PC, the clock was set back: view-only until corrected. Agreement clears
   * a previous detection. Offline or a server behind the PC (clock set forward, expiry handles that) changes nothing.
   * Never touches a quarantine: only recoverClock's agreement (or a valid code) may end one.
   */
  async checkTrustedTime(trustedTime: () => Promise<number | null>): Promise<boolean> {
    if (!this.text || this.tampered || this.quarantinedFlag) return false;
    const server = await this.fetchTrusted(trustedTime);
    if (server === null) return false;
    const now = this.now().getTime();
    if (server - now > ONLINE_CLOCK_TOLERANCE_MS) { this.trustedAhead = true; return true; }
    if (Math.abs(server - now) <= ONLINE_CLOCK_TOLERANCE_MS) this.trustedAhead = false;
    return false;
  }

  private async fetchTrusted(trustedTime: () => Promise<number | null>): Promise<number | null> {
    try {
      const server = await trustedTime();
      return server !== null && Number.isFinite(server) ? server : null;
    } catch { return null; }
  }

  private persist(marker: SeenMarker): void {
    this.counter = marker.counter;
    this.lastSeen = marker.ms;
    this.lastPersisted = marker.ms;
    try {
      this.deps.storage.writeMarkers(marker);
      this.pending = null;
    } catch {
      // A failed slot write must never stop the app; the same marker is retried on the next refresh so the slots
      // can never drift more than one counter apart (the crash tolerance evaluateMarkers allows).
      this.pending = marker;
    }
    this.lastStamp = this.safeStamp();
  }
}

/** The app may open its data (read-only if expired/quarantined) once a genuine license for this device exists or existed. */
export const hasUsableLicense = (s: LicenseStatus): boolean => s.state === 'active' || s.state === 'expired' || s.state === 'clock';
