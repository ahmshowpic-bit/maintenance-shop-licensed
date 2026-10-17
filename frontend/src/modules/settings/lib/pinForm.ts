/** 4-digit app lock helpers (pure, unit-tested). */
export const PIN_LENGTH = 4;

/** Keeps digits only and caps the length: what a PIN field should hold after every keystroke. */
export const cleanPin = (v: string): string => v.replace(/\D/g, '').slice(0, PIN_LENGTH);

export const isPin = (v: string): boolean => /^\d{4}$/.test(v);

/** Errors for the "new PIN + confirmation" pair (empty object = valid). */
export function validateNewPin(pin: string, confirm: string): { pin?: string; confirm?: string } {
  if (!isPin(pin)) return { pin: 'الرمز يجب أن يكون 4 أرقام' };
  if (pin !== confirm) return { confirm: 'تأكيد الرمز غير مطابق' };
  return {};
}

export const DEFAULT_SHOP_NAME = 'AHMED FIX PRO';
export const DEVELOPER = { name: 'AHMED SAYED', phone: '01145194588' } as const;
