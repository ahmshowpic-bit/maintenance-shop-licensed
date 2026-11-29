/** كلمة مرور النسخة الاحتياطية المحلية: 4 أرقام بالضبط عند الإنشاء والفحص والاسترجاع (قرار المالك 29 نوفمبر 2026). */
export const PASSWORD_LENGTH = 4;
export const onlyDigits = (v: string): string => v.replace(/\D/g, '').slice(0, PASSWORD_LENGTH);

export function validateNewPassword(password: string, confirm: string): { password?: string; confirm?: string } {
  const e: { password?: string; confirm?: string } = {};
  if (!new RegExp(`^\\d{${PASSWORD_LENGTH}}$`).test(password)) e.password = `كلمة المرور يجب أن تكون ${PASSWORD_LENGTH} أرقام فقط`;
  else if (confirm !== password) e.confirm = 'كلمتا المرور غير متطابقتين';
  return e;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} بايت`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} ك.ب`;
  return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} م.ب`;
}

/** Whole days between `iso` and `now` (never negative). */
export function daysSince(iso: string | null, now: Date = new Date()): number | null {
  if (!iso) return null;
  return Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / 86_400_000));
}

/** The home screen reminds the owner when there is no backup, or the last one is older than this many days. */
export const BACKUP_STALE_DAYS = 7;
export const backupIsStale = (iso: string | null, now: Date = new Date()): boolean => {
  const d = daysSince(iso, now);
  return d === null || d >= BACKUP_STALE_DAYS;
};
