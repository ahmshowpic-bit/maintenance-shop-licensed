import crypto from 'node:crypto';
import type { LicenseStatus } from '../../../../shared/types/license';

export interface PublicJwk { kty: 'EC'; crv: 'P-256'; x: string; y: string }
/** Signed payload produced by the license tool: v=format, d=device, n=owner, i=issued, e=expiry, k=activation number. */
export interface LicensePayload { v: number; d: string; n: string; i: string; e: string; k: number }

/** A user-facing licensing failure (wrong code, other device, ...). */
export class LicenseError extends Error {
  constructor(message: string) { super(message); this.name = 'LicenseError'; }
}

/** The clock may be this far behind the last time the app ran before we call it tampering (time-zone changes, DST). */
export const CLOCK_TOLERANCE_MS = 24 * 3600 * 1000;

export const normDevice = (s: string): string => s.replace(/\s+/g, '').toUpperCase();
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const LIC_RE = /LIC1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/;

/** Local calendar date, same convention as the license tool. */
export function localDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function daysBetween(a: string, b: string): number {
  const [y1, m1, d1] = a.split('-').map(Number) as [number, number, number];
  const [y2, m2, d2] = b.split('-').map(Number) as [number, number, number];
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
}

/** Pulls the license out of whatever the customer pasted (the whole WhatsApp message is fine). */
export function extractLicense(text: string): string | null {
  const m = LIC_RE.exec(text.replace(/\s+/g, ''));
  return m ? m[0] : null;
}

export type VerifyResult = { ok: true; payload: LicensePayload; text: string } | { ok: false; reason: 'format' | 'signature' };

export function verifyLicenseText(input: string, pub: PublicJwk): VerifyResult {
  const text = extractLicense(input);
  if (!text) return { ok: false, reason: 'format' };
  const [, p, s] = text.split('.') as [string, string, string];
  try {
    const sig = Buffer.from(s, 'base64url');
    if (sig.length !== 64) return { ok: false, reason: 'signature' };
    const key = crypto.createPublicKey({ key: pub, format: 'jwk' });
    // the license tool signs with WebCrypto: raw r||s (IEEE P1363), not DER
    const good = crypto.verify('sha256', Buffer.from(p, 'utf8'), { key, dsaEncoding: 'ieee-p1363' }, sig);
    if (!good) return { ok: false, reason: 'signature' };
    const o = JSON.parse(Buffer.from(p, 'base64url').toString('utf8')) as Partial<LicensePayload>;
    if (o.v !== 1 || typeof o.d !== 'string' || typeof o.n !== 'string' || typeof o.k !== 'number'
      || typeof o.e !== 'string' || !DATE_RE.test(o.e) || typeof o.i !== 'string' || !DATE_RE.test(o.i)) return { ok: false, reason: 'format' };
    return { ok: true, payload: o as LicensePayload, text };
  } catch {
    return { ok: false, reason: 'signature' };
  }
}

export interface EvalInput { licenseText: string | null; deviceId: string; now: Date; lastSeenMs: number | null; pub: PublicJwk }

/** Pure: turns (stored license, this device, the clock) into the status the app acts on. */
export function evaluateLicense(i: EvalInput): LicenseStatus {
  const base = { deviceId: i.deviceId, owner: null, expiresAt: null, daysLeft: null, activations: null } as const;
  if (!i.licenseText) return { ...base, state: 'none', message: 'البرنامج غير مفعّل على هذا الجهاز.' };
  const v = verifyLicenseText(i.licenseText, i.pub);
  if (!v.ok) return { ...base, state: 'invalid', message: 'كود التفعيل المحفوظ غير صالح. أدخل كود تفعيل جديد.' };
  const p = v.payload;
  const known = { deviceId: i.deviceId, owner: p.n, expiresAt: p.e, activations: p.k };
  if (normDevice(p.d) !== normDevice(i.deviceId)) {
    return { ...known, owner: null, expiresAt: null, activations: null, daysLeft: null, state: 'mismatch', message: 'كود التفعيل هذا مخصص لجهاز آخر.' };
  }
  const daysLeft = daysBetween(localDate(i.now), p.e);
  if (i.lastSeenMs !== null && i.now.getTime() < i.lastSeenMs - CLOCK_TOLERANCE_MS) {
    return { ...known, daysLeft: Math.max(0, daysLeft), state: 'clock', message: 'تاريخ الجهاز أقدم من آخر استخدام للبرنامج. صحّح التاريخ والوقت في إعدادات الجهاز. البرنامج في وضع العرض فقط.' };
  }
  if (daysLeft <= 0) {
    return { ...known, daysLeft: 0, state: 'expired', message: `انتهى الترخيص بتاريخ ${p.e}. البرنامج في وضع العرض فقط، أدخل كود التجديد من الإعدادات.` };
  }
  return { ...known, daysLeft, state: 'active', message: `الترخيص ساري حتى ${p.e}.` };
}
