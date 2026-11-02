import { localDateKey } from '../../core/utils/dates';
import { AppError } from '../../core/errors';
import { PERIOD_KINDS, type PeriodKind } from '../../../../shared/types/reports';

const pad = (n: number): string => String(n).padStart(2, '0');
const parse = (day: string): [number, number, number] => day.split('-').map(Number) as [number, number, number];
/** "2026-10-31" + 1 → "2026-11-01" (pure calendar arithmetic, no time zone involved). */
export const addDays = (day: string, n: number): string => { const [y, m, d] = parse(day); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };

/** The UTC instant at which the Cairo calendar day `day` starts (Egypt is UTC+2, or +3 in summer). */
export function cairoDayStart(day: string): string {
  const [y, m, d] = parse(day);
  for (const offset of [2, 3]) {
    const t = Date.UTC(y, m - 1, d, -offset);
    if (localDateKey(new Date(t).toISOString()) === day && localDateKey(new Date(t - 1).toISOString()) !== day) return new Date(t).toISOString();
  }
  return new Date(Date.UTC(y, m - 1, d, -2)).toISOString();
}

export const cairoToday = (now: Date = new Date()): string => localDateKey(now.toISOString());
export const cairoDayRange = (day: string): { from: string; to: string } => ({ from: cairoDayStart(day), to: cairoDayStart(addDays(day, 1)) });

const MAX_DAYS = 366;
const isDay = (s: string | undefined): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

/** Turns a named period (or custom first/last day, inclusive) into a [from, to) range of Cairo days. */
export function resolvePeriod(kind: PeriodKind, now: Date, custom?: { from?: string; to?: string }): { kind: PeriodKind; from: string; to: string; days: number } {
  if (!PERIOD_KINDS.includes(kind)) throw new AppError('VALIDATION_ERROR', 'فترة غير صالحة', 422);
  const today = cairoToday(now);
  let first: string; let lastExclusive: string;
  switch (kind) {
    case 'today': first = today; lastExclusive = addDays(today, 1); break;
    case 'yesterday': first = addDays(today, -1); lastExclusive = today; break;
    case 'last7': first = addDays(today, -6); lastExclusive = addDays(today, 1); break;
    case 'month': { const [y, m] = parse(today); first = `${y}-${pad(m)}-01`; lastExclusive = m === 12 ? `${y + 1}-01-01` : `${y}-${pad(m + 1)}-01`; break; }
    case 'last_month': { const [y, m] = parse(today); lastExclusive = `${y}-${pad(m)}-01`; first = m === 1 ? `${y - 1}-12-01` : `${y}-${pad(m - 1)}-01`; break; }
    case 'custom': {
      if (!isDay(custom?.from) || !isDay(custom?.to)) throw new AppError('VALIDATION_ERROR', 'حدّد تاريخ البداية والنهاية', 422);
      if (custom.to < custom.from) throw new AppError('VALIDATION_ERROR', 'تاريخ النهاية قبل تاريخ البداية', 422);
      first = custom.from; lastExclusive = addDays(custom.to, 1); break;
    }
  }
  const days = Math.round((Date.parse(lastExclusive) - Date.parse(first)) / 86_400_000);
  if (days > MAX_DAYS) throw new AppError('VALIDATION_ERROR', `الفترة أطول من ${MAX_DAYS} يوماً`, 422);
  return { kind, from: cairoDayStart(first), to: cairoDayStart(lastExclusive), days };
}

/** Every Cairo day key in [from, to). */
export function dayKeys(from: string, to: string): string[] {
  const out: string[] = [];
  let d = localDateKey(from);
  const end = localDateKey(new Date(Date.parse(to) - 1).toISOString());
  for (let i = 0; i <= MAX_DAYS && d <= end; i++) { out.push(d); d = addDays(d, 1); }
  return out;
}

/** "2026-10" for the Cairo month that contains `now`. */
export const cairoMonthKey = (now: Date = new Date()): string => cairoToday(now).slice(0, 7);

const isMonthKey = (s: string | undefined): s is string => !!s && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

/** [from, to) of the Cairo calendar month `YYYY-MM`. Future months are refused (nothing can have happened in them yet). */
export function resolveMonth(key: string | undefined, now: Date = new Date()): { key: string; isCurrent: boolean; from: string; to: string } {
  const current = cairoMonthKey(now);
  const k = key ?? current;
  if (!isMonthKey(k)) throw new AppError('VALIDATION_ERROR', 'شهر غير صالح (YYYY-MM)', 422);
  if (k > current) throw new AppError('VALIDATION_ERROR', 'لا يمكن عرض شهر لم يأتِ بعد', 422);
  const [y, m] = k.split('-').map(Number) as [number, number];
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${pad(m + 1)}-01`;
  return { key: k, isCurrent: k === current, from: cairoDayStart(`${k}-01`), to: cairoDayStart(next) };
}

/** "2026-10", -1 → "2026-09" (calendar arithmetic on month keys). */
export function shiftMonthKey(key: string, delta: number): string {
  const [y, m] = key.split('-').map(Number) as [number, number];
  const t = y * 12 + (m - 1) + delta;
  return `${Math.floor(t / 12)}-${pad((t % 12) + 1)}`;
}
