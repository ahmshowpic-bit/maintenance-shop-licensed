import { AppError } from '../errors';

export type Piastres = number;

export function assertPiastres(v: unknown, label = 'amount'): asserts v is Piastres {
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) {
    throw new AppError('VALIDATION_ERROR', `${label} must be an integer number of piastres`, 422);
  }
}

/** "12.5" | 12.5 -> 1250. Rejects more than 2 decimals; no floating-point arithmetic involved. */
export function egpToPiastres(value: number | string): Piastres {
  const s = String(value).trim();
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) throw new AppError('VALIDATION_ERROR', `Invalid EGP amount: "${s}"`, 422);
  const cents = Number(m[2]) * 100 + Number((m[3] ?? '').padEnd(2, '0') || '0');
  if (!Number.isSafeInteger(cents)) throw new AppError('VALIDATION_ERROR', 'Amount too large', 422);
  return m[1] === '-' ? -cents : cents;
}

/** Old-program REAL pounds -> piastres (importer only; rounds half away from zero). */
export function legacyPoundsToPiastres(pounds: number): Piastres {
  if (!Number.isFinite(pounds)) throw new AppError('VALIDATION_ERROR', 'Invalid legacy amount', 422);
  return Math.sign(pounds) * Math.round(Math.abs(pounds) * 100);
}

export const formatEgp = (p: Piastres): string =>
  new Intl.NumberFormat('ar-EG', { style: 'currency', currency: 'EGP' }).format(p / 100);
