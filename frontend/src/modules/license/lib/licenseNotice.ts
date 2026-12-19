import type { LicenseStatus } from '@shared/types/license';

export const EXPIRY_WARNING_DAYS = 14;
export interface LicenseNotice { level: 'danger' | 'warning'; text: string }

/** The banner shown at the top of every page; null = nothing to say. */
export function licenseNotice(s: LicenseStatus | undefined): LicenseNotice | null {
  if (!s) return null;
  if (s.state === 'expired') return { level: 'danger', text: 'انتهى ترخيص البرنامج: البرنامج في وضع العرض فقط. أدخل كود التجديد من الإعدادات.' };
  // 'clock' covers a wrong date and a quarantined license after tamper evidence; the status message names the actual remedy.
  if (s.state === 'clock') return { level: 'danger', text: s.message || 'تاريخ الجهاز غير صحيح: صحّح التاريخ والوقت في إعدادات الجهاز. البرنامج في وضع العرض فقط.' };
  if (s.state === 'active' && s.daysLeft !== null && s.daysLeft <= EXPIRY_WARNING_DAYS) {
    return { level: 'warning', text: s.daysLeft <= 1 ? 'ينتهي ترخيص البرنامج غدًا. تواصل معنا للتجديد.' : `ينتهي ترخيص البرنامج خلال ${s.daysLeft} يوم. تواصل معنا للتجديد.` };
  }
  return null;
}

export const stateLabel: Record<LicenseStatus['state'], { text: string; tone: 'ok' | 'warn' | 'bad' }> = {
  active: { text: 'ساري', tone: 'ok' },
  expired: { text: 'منتهي', tone: 'bad' },
  clock: { text: 'تاريخ الجهاز غير صحيح', tone: 'bad' },
  none: { text: 'غير مفعّل', tone: 'bad' },
  invalid: { text: 'كود غير صالح', tone: 'bad' },
  mismatch: { text: 'لجهاز آخر', tone: 'bad' },
};
