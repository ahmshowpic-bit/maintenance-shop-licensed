/** Money is ALWAYS integer piastres in state and on the wire; strings exist only inside inputs. */
export type Piastres = number;

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

/** "1,250.5 ج.م" — Latin digits (like the old program), decimals only when needed. */
export function formatEgp(p: Piastres): string {
  const sign = p < 0 ? '-' : '';
  const abs = Math.abs(p);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  const w = whole.toLocaleString('en-US');
  return `${sign}${frac ? `${w}.${String(frac).padStart(2, '0')}` : w} ج.م`;
}

/** A signed amount split for display: the sign is shown apart from the number (see SignedMoney), and zero has no sign. */
export function signedParts(p: Piastres): { sign: '+' | '−' | ''; abs: Piastres } {
  return { sign: p > 0 ? '+' : p < 0 ? '−' : '', abs: Math.abs(p) };
}

/** piastres → text for an input: 25000 → "250", 25050 → "250.50", null → "". */
export function piastresToInput(p: Piastres | null): string {
  if (p === null) return '';
  const whole = Math.floor(p / 100);
  const frac = p % 100;
  return frac ? `${whole}.${String(frac).padStart(2, '0')}` : String(whole);
}

/**
 * Text typed by the owner → piastres. Accepts Arabic/Persian digits, "," or "٫" as the decimal mark, up to 2 decimals.
 * '' → null (empty), anything else invalid → 'invalid'. Pure integer maths: no floating point ever touches money.
 */
export function parseEgpInput(text: string): Piastres | null | 'invalid' {
  let t = text.trim().replace(/\s+/g, '');
  if (t === '') return null;
  t = t.replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d))).replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)));
  t = t.replace(/[٫,،]/g, '.');
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return 'invalid';
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}
