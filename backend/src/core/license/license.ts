import crypto from 'node:crypto';
import { GATE_ENTITLEMENT, type LicenseFeatureName, type LicenseGateName, type LicenseStatus } from '../../../../shared/types/license';

export interface PublicJwk { kty: 'EC'; crv: 'P-256'; x: string; y: string }
/** Signed payload produced by the license tool: v=format, d=device, n=owner, i=issued, e=expiry, k=activation number. */
interface LicensePayloadBase { d: string; n: string; i: string; e: string; k: number }
export interface LicensePayloadV1 extends LicensePayloadBase { v: 1 }
export type LicensePlan = 'lifetime' | 'term';
/**
 * Final license-tool spec (mirrored by verifyLicenseText below; the tool's
 * license-core.js validatePayload is the reference):
 *   LIC1.<payload>.<sig>  payload {v:1,d,n,i,e,k}; ECDSA P-256/SHA-256,
 *                         raw r||s, signature over UTF-8 payload segment only.
 *   LIC2.<payload>.<sig>  payload {v:2,d,n,i,e,k,t,x,nonce,p,pl[,hw],f,fv:2};
 *                         signature over UTF-8 "LIC2." + payload segment
 *                         (domain separation — signing the segment alone,
 *                         as LIC1 does, is NOT a valid LIC2 code).
 * t=issued (ms), x=start of the expiry day (ms), nonce=16 random bytes
 * base64url, p=previous activation number (always k-1), pl=plan,
 * hw=optional hardware fingerprint, f=entitlements, fv=feature-schema 2.
 * A lifetime code carries the sentinel expiry e=9999-12-31 (x = its start
 * of day); a term/pre-plan code must never carry the sentinel.
 *
 * Legacy LIC2 field sets the tool still honours, and so do we:
 *   - no pl/hw/f        pre-plan code: implicit term, every feature open
 *   - pl[,hw]           plan code, no feature gating: every feature open
 *   - pl[,hw]+f, no fv  legacy gating: f names only sync/reports/shortages
 *                       (the three that existed then); the other eight
 *                       entitlements stay open for that customer
 *   - pl[,hw]+f+fv:2    current: f is exact over all 11 entitlements
 * hw/f/fv without pl, fv without f, or any other field set is invalid.
 */
export type LicenseFeature = LicenseFeatureName;
export type { LicenseGateName };
/** The 11 tool entitlements, canonical signed order. */
export const ALL_FEATURES: LicenseFeature[] = [
  'sync', 'reports', 'shortages', 'inventory', 'customers',
  'suppliers', 'repairs', 'treasury', 'backup', 'whatsapp', 'export',
];
/** The only entitlements a legacy f (no fv) could gate. */
export const LEGACY_FEATURES: LicenseFeature[] = ['sync', 'reports', 'shortages'];
export const FEATURE_VERSION = 2;
export const LIFETIME_EXPIRY = '9999-12-31';
export interface LicensePayloadV2 extends LicensePayloadBase {
  v: 2; t: number; x: number; nonce: string; p: number;
  pl?: LicensePlan; hw?: string; f?: LicenseFeature[]; fv?: typeof FEATURE_VERSION;
}
export type LicensePayload = LicensePayloadV1 | LicensePayloadV2;

export const planOf = (p: LicensePayload): LicensePlan => (p.v === 2 && p.pl === 'lifetime' ? 'lifetime' : 'term');

/**
 * Effective entitlements of this payload: no f (v1 / pre-feature v2) = all 11;
 * f+fv:2 = exactly f; legacy f without fv = f over sync/reports/shortages
 * with the other eight open. Returned in canonical tool order.
 */
export const featuresOf = (p: LicensePayload): LicenseFeature[] => {
  if (p.v !== 2 || p.f === undefined) return [...ALL_FEATURES];
  if (p.fv === FEATURE_VERSION) return [...p.f];
  return ALL_FEATURES.filter((f) => !LEGACY_FEATURES.includes(f) || p.f!.includes(f));
};

/** Internal gate -> signed entitlement (maintenance/staff->repairs, profits->reports; see shared/types/license). */
export const entitlementOfGate = (gate: LicenseGateName): LicenseFeature => GATE_ENTITLEMENT[gate];

/**
 * Does this signed payload belong to this PC? Lifetime with hw: the hardware
 * fingerprint must match exactly — the device code alone never suffices (a
 * cloned Windows install moved to new hardware keeps its MachineGuid).
 * Lifetime without hw (the tool issues it only after an explicit warning):
 * binds to the device code d, the only binding it carries. Term: the device
 * code OR the hardware fingerprint, so existing term codes keep working and
 * a term code with hw survives a Windows reinstall.
 */
export function licenseMatchesDevice(p: LicensePayload, deviceId: string, hardwareId: string | null | undefined): boolean {
  const hwMatch = p.v === 2 && typeof p.hw === 'string' && !!hardwareId && p.hw.toLowerCase() === hardwareId.toLowerCase();
  if (planOf(p) === 'lifetime' && p.v === 2 && p.hw !== undefined) return hwMatch;
  return normDevice(p.d) === normDevice(deviceId) || hwMatch;
}

/** A user-facing licensing failure (wrong code, other device, ...). */
export class LicenseError extends Error {
  constructor(message: string) { super(message); this.name = 'LicenseError'; }
}

/** The clock may be this far behind the last time the app ran before we call it tampering (time-zone changes, DST). */
export const CLOCK_TOLERANCE_MS = 24 * 3600 * 1000;

/**
 * Fingerprint (sha256 of "x.y") of the shipped license public key, kept here as a second copy: licenseService and
 * licenseGuard assert the key they were handed still matches it, so swapping the key in publicKey.ts alone is caught.
 */
export const LICENSE_PUBLIC_KEY_FINGERPRINT = 'c3df458d27200f29aeb01d3ef0a20dada42d3bda9b7c12135a275eb2df5693d0';
export const publicKeyFingerprint = (pub: PublicJwk): string =>
  crypto.createHash('sha256').update(`${pub.x}.${pub.y}`).digest('hex');
export function assertLicenseKeyIntegrity(pub: PublicJwk): void {
  if (publicKeyFingerprint(pub) !== LICENSE_PUBLIC_KEY_FINGERPRINT) throw new Error('license key integrity check failed');
}

/**
 * One "last time the app ran" marker. The same marker is sealed in three separate places (see FileLicenseStorage);
 * `counter` only ever grows, so rolling one copy back — or deleting/corrupting one — disagrees with the others.
 */
export interface SeenMarker { ms: number; counter: number; licenseHash: string; /** highest activation number (payload k) ever activated here: an older code can never replace a newer one */ k: number }
/** What one marker slot held on load. `legacy` is the old single plain-ms marker from before the three slots existed. */
export type MarkerSlot =
  | { state: 'missing' }
  | { state: 'invalid' }
  | { state: 'legacy'; ms: number }
  | { state: 'ok'; marker: SeenMarker };

export const licenseHashOf = (text: string): string => crypto.createHash('sha256').update(text).digest('hex');

export interface MarkerVerdict {
  /** Slots were deleted, corrupted, or disagree beyond what a crash mid-write explains: view-only, never a bypass. */
  tampered: boolean;
  /** Newest marker time across the slots (the clock-rollback reference), null when no slot held one. */
  maxMs: number | null;
  maxCounter: number;
  maxK: number;
  /** Legacy single marker, or a consistent set sealed for a previous license text: rewrite all slots on refresh. */
  needsSeed: boolean;
}

/**
 * Pure: judges the three marker slots against the stored license. No license yet (fresh install) is never tampering.
 * Crash tolerance: one interrupted write leaves counters at most 1 apart, with the higher counter never older.
 */
export function evaluateMarkers(slots: MarkerSlot[], licenseText: string | null): MarkerVerdict {
  const ok = slots.flatMap((s) => (s.state === 'ok' ? [s.marker] : []));
  const legacy = slots.flatMap((s) => (s.state === 'legacy' ? [s.ms] : []));
  const maxMs = Math.max(...ok.map((m) => m.ms), ...legacy, Number.NEGATIVE_INFINITY);
  const base = { maxMs: Number.isFinite(maxMs) ? maxMs : null, maxCounter: Math.max(0, ...ok.map((m) => m.counter)), maxK: Math.max(0, ...ok.map((m) => m.k ?? 0)) };
  if (!licenseText) return { ...base, tampered: false, needsSeed: false };
  const bad = { ...base, tampered: true, needsSeed: false };
  if (slots.some((s) => s.state === 'invalid')) return bad;                       // present but corrupt/unsealable
  if (legacy.length > 0) {
    // Pre-slot install: the one legacy marker, other slots not written yet (or a seeding write was interrupted).
    // Seed the rest on first refresh instead of locking the owner out — unless a seeded slot disagrees with it.
    const seedMs = Math.max(...legacy);
    if (ok.some((m) => m.counter > 1 || Math.abs(m.ms - seedMs) > CLOCK_TOLERANCE_MS)) return bad;
    return { ...base, tampered: false, needsSeed: true };
  }
  if (ok.length === 0) return bad;                                                // license exists, every marker deleted
  if (ok.length < slots.length) return bad;                                       // a slot deleted while others remain
  const counters = ok.map((m) => m.counter);
  if (Math.max(...counters) - Math.min(...counters) > 1) return bad;              // counter rolled back / slot replaced
  const newest = Math.max(...counters);
  const newestMs = Math.min(...ok.filter((m) => m.counter === newest).map((m) => m.ms));
  if (ok.some((m) => m.ms > newestMs + CLOCK_TOLERANCE_MS)) return bad;           // older counter claims a later time
  if (ok.some((m) => m.counter === newest && Math.abs(m.ms - newestMs) > CLOCK_TOLERANCE_MS)) return bad;
  // A consistent set sealed for a previous license text (renewal crash, restored license file): the times still
  // bind, only the hash is re-sealed on refresh. A MIXED set is one slot replaced — tampering.
  const hashes = new Set(ok.map((m) => m.licenseHash));
  if (hashes.size > 1) {
    const topHashes = new Set(ok.filter((m) => m.counter === newest).map((m) => m.licenseHash));
    if (topHashes.size > 1 || newest === Math.min(...counters)) return bad;
    return { ...base, tampered: false, needsSeed: true };                         // interrupted renewal write
  }
  return { ...base, tampered: false, needsSeed: !hashes.has(licenseHashOf(licenseText)) };
}

export const normDevice = (s: string): string => s.replace(/\s+/g, '').toUpperCase();
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DEVICE_RE = /^[0-9A-F]{4}(-[0-9A-F]{4}){4}$/;
/** hw as the tool accepts it: an opaque fingerprint hash string (this app's is 64 lowercase hex). */
const HW_RE = /^[A-Za-z0-9][A-Za-z0-9._:\-]{7,127}$/;
const LIC_RE = /LIC[12]\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/;
const MAX_LICENSE_CHARS = 4096;

/** Local calendar date, same convention as the license tool. */
export function localDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function daysBetween(a: string, b: string): number {
  const [y1, m1, d1] = a.split('-').map(Number) as [number, number, number];
  const [y2, m2, d2] = b.split('-').map(Number) as [number, number, number];
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
}
/** A real calendar date (2027-02-31 is not one), returned as local start-of-day ms; null when invalid. */
function startOfDayMs(s: unknown): number | null {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return null;
  const [y, m, d] = s.split('-').map(Number) as [number, number, number];
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d ? dt.getTime() : null;
}

/** Pulls the license out of whatever the customer pasted (the whole WhatsApp message is fine). */
export function extractLicense(text: string): string | null {
  const m = LIC_RE.exec(text.replace(/\s+/g, ''));
  return m ? m[0] : null;
}

/** Strict canonical base64url (no padding, no non-canonical trailing bits), as the tool encodes. */
function unb64uStrict(seg: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]+$/.test(seg) || seg.length % 4 === 1) return null;
  const buf = Buffer.from(seg, 'base64url');
  return buf.toString('base64url') === seg ? buf : null;
}

/** f exactly as signed: duplicate-free, canonical order, subset of the allowed catalog for its fv. */
function isValidFeatures(f: unknown, fv: unknown): boolean {
  if (fv !== undefined && fv !== FEATURE_VERSION) return false;
  if (!Array.isArray(f)) return false;
  const allowed = fv === FEATURE_VERSION ? ALL_FEATURES : LEGACY_FEATURES;
  if (f.some((x) => !(allowed as string[]).includes(x as string))) return false;
  const canonical = allowed.filter((x) => f.includes(x));
  return canonical.length === f.length && canonical.every((v, idx) => v === f[idx]);
}

const V2_BASE_FIELDS = ['v', 'd', 'n', 'i', 'e', 'k', 't', 'x', 'nonce', 'p'];
const V2_FIELD_SETS = [
  V2_BASE_FIELDS,
  [...V2_BASE_FIELDS, 'pl'],
  [...V2_BASE_FIELDS, 'pl', 'hw'],
  [...V2_BASE_FIELDS, 'pl', 'f'],
  [...V2_BASE_FIELDS, 'pl', 'hw', 'f'],
  [...V2_BASE_FIELDS, 'pl', 'f', 'fv'],
  [...V2_BASE_FIELDS, 'pl', 'hw', 'f', 'fv'],
];
const fieldsMatch = (o: Record<string, unknown>, sets: string[][]): boolean => {
  const keys = Object.keys(o).sort();
  return sets.some((set) => {
    const sorted = [...set].sort();
    return keys.length === sorted.length && keys.every((key, idx) => key === sorted[idx]);
  });
};

export type VerifyResult = { ok: true; payload: LicensePayload; text: string } | { ok: false; reason: 'format' | 'signature' };

export function verifyLicenseText(input: string, pub: PublicJwk): VerifyResult {
  const text = extractLicense(input);
  if (!text || text.length > MAX_LICENSE_CHARS) return { ok: false, reason: 'format' };
  const [prefix, p, s] = text.split('.') as [string, string, string];
  const version = prefix === 'LIC2' ? 2 : 1;
  const sig = unb64uStrict(s);
  const payloadBytes = unb64uStrict(p);
  if (!sig || sig.length !== 64 || !payloadBytes || payloadBytes.length > 2048) return { ok: false, reason: 'format' };
  try {
    const key = crypto.createPublicKey({ key: pub, format: 'jwk' });
    // The tool signs with WebCrypto: raw r||s (IEEE P1363), not DER. LIC2 is
    // domain-separated: the signed bytes are UTF-8 "LIC2." + payload segment.
    // LIC1 (legacy) signs the payload segment alone. The two never cross-verify.
    const signed = Buffer.from(version === 2 ? `LIC2.${p}` : p, 'utf8');
    const good = crypto.verify('sha256', signed, { key, dsaEncoding: 'ieee-p1363' }, sig);
    if (!good) return { ok: false, reason: 'signature' };
    const o = JSON.parse(payloadBytes.toString('utf8')) as Record<string, unknown>;
    if (!o || typeof o !== 'object' || Array.isArray(o)) return { ok: false, reason: 'format' };
    const bad = { ok: false, reason: 'format' } as const;
    if (o.v !== version) return bad;
    if (!fieldsMatch(o, version === 2 ? V2_FIELD_SETS : [['v', 'd', 'n', 'i', 'e', 'k']])) return bad;
    if (typeof o.d !== 'string' || !o.d || o.d.length > 128 || /\s/.test(o.d)) return bad;
    if (version === 2 && !DEVICE_RE.test(o.d)) return bad;               // LIC2 device codes are canonical
    if (typeof o.n !== 'string' || !o.n.trim() || o.n.length > 200) return bad;
    const issuedDay = startOfDayMs(o.i);
    const expiryDay = startOfDayMs(o.e);
    if (issuedDay === null || expiryDay === null || (o.e as string) <= (o.i as string)) return bad;
    if (!Number.isInteger(o.k) || (o.k as number) < 1) return bad;
    if (version === 1) return { ok: true, payload: o as unknown as LicensePayloadV1, text };
    // LIC2 consistency, exactly as the tool validates before signing.
    if (!Number.isInteger(o.t) || (o.t as number) <= 0 || localDate(new Date(o.t as number)) !== o.i) return bad;
    if (!Number.isInteger(o.x) || o.x !== expiryDay || (o.x as number) <= (o.t as number)) return bad;
    if (!Number.isInteger(o.p) || o.p !== (o.k as number) - 1) return bad;
    const nonce = typeof o.nonce === 'string' ? unb64uStrict(o.nonce) : null;
    if (!nonce || nonce.length !== 16) return bad;
    if (o.pl !== undefined && o.pl !== 'lifetime' && o.pl !== 'term') return bad;
    if (o.hw !== undefined && (typeof o.hw !== 'string' || !HW_RE.test(o.hw))) return bad;
    if (o.f !== undefined && !isValidFeatures(o.f, o.fv)) return bad;
    if (o.fv !== undefined && o.fv !== FEATURE_VERSION) return bad;
    // Lifetime <=> sentinel expiry, in both directions, even when signed.
    if (o.pl === 'lifetime' && o.e !== LIFETIME_EXPIRY) return bad;
    if (o.pl !== 'lifetime' && (o.e as string) >= LIFETIME_EXPIRY) return bad;
    return { ok: true, payload: o as unknown as LicensePayloadV2, text };
  } catch {
    return { ok: false, reason: 'signature' };
  }
}

export interface EvalInput { licenseText: string | null; deviceId: string; hardwareId?: string | null; now: Date; lastSeenMs: number | null; pub: PublicJwk; tampered?: boolean; maxActivations?: number }

/** Pure: turns (stored license, this device, the clock) into the status the app acts on. */
export function evaluateLicense(i: EvalInput): LicenseStatus {
  const base = { deviceId: i.deviceId, hardwareId: i.hardwareId ?? null, plan: null, features: [] as LicenseFeature[], owner: null, expiresAt: null, daysLeft: null, activations: null } as const;
  if (!i.licenseText) return { ...base, state: 'none', message: 'البرنامج غير مفعّل على هذا الجهاز.' };
  const v = verifyLicenseText(i.licenseText, i.pub);
  if (!v.ok) return { ...base, state: 'invalid', message: 'كود التفعيل المحفوظ غير صالح. أدخل كود تفعيل جديد.' };
  const p = v.payload;
  const lifetime = planOf(p) === 'lifetime';
  const known = {
    deviceId: i.deviceId, hardwareId: i.hardwareId ?? null, plan: planOf(p), features: featuresOf(p), owner: p.n,
    expiresAt: lifetime ? null : p.e, activations: p.k,
  };
  if (!licenseMatchesDevice(p, i.deviceId, i.hardwareId)) {
    return {
      ...known, owner: null, expiresAt: null, activations: null, daysLeft: null, features: [], state: 'mismatch',
      message: lifetime
        ? 'هذا الترخيص مدى الحياة مخصص لجهاز آخر، أو تغيّرت مكوّنات هذا الجهاز. يلزم اشتراك جديد لهذا الجهاز.'
        : 'كود التفعيل هذا مخصص لجهاز آخر.',
    };
  }
  const daysLeft = lifetime ? null : daysBetween(localDate(i.now), p.e);
  const shownDays = daysLeft === null ? null : Math.max(0, daysLeft);
  if (i.maxActivations !== undefined && p.k < i.maxActivations) {
    return { ...known, daysLeft: shownDays, state: 'clock', message: 'كود التفعيل المحفوظ أقدم من آخر كود تم تفعيله على هذا الجهاز. البرنامج في وضع العرض فقط. أدخل أحدث كود تفعيل من الإعدادات.' };
  }
  if (i.tampered) {
    return { ...known, daysLeft: shownDays, state: 'clock', message: 'تعذّر التحقق من سلامة بيانات التفعيل على هذا الجهاز. البرنامج في وضع العرض فقط. صحّح تاريخ الجهاز ووقته، ثم أعد إدخال كود التفعيل من الإعدادات أو تواصل مع الدعم.' };
  }
  if (i.lastSeenMs !== null && i.now.getTime() < i.lastSeenMs - CLOCK_TOLERANCE_MS) {
    return { ...known, daysLeft: shownDays, state: 'clock', message: 'تاريخ الجهاز أقدم من آخر استخدام للبرنامج. صحّح التاريخ والوقت في إعدادات الجهاز. البرنامج في وضع العرض فقط.' };
  }
  if (daysLeft !== null && daysLeft <= 0) {
    return { ...known, daysLeft: 0, state: 'expired', message: `انتهى الترخيص بتاريخ ${p.e}. البرنامج في وضع العرض فقط، أدخل كود التجديد من الإعدادات.` };
  }
  return {
    ...known, daysLeft, state: 'active',
    message: lifetime ? 'الترخيص مدى الحياة ساري على هذا الجهاز.' : `الترخيص ساري حتى ${p.e}.`,
  };
}
