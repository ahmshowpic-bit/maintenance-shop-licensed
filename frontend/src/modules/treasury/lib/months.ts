import { addDays } from './range';

const MONTH_NAMES = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'] as const;

/** A month the owner can compare with: `key` is "2026-09"; `name` is «سبتمبر», or «سبتمبر 2025» when it is not in the current year. */
export interface MonthOption { key: string; name: string }

const parse = (key: string): { y: number; m: number } => { const [y, m] = key.split('-').map(Number) as [number, number]; return { y, m }; };
const keyOf = (y: number, m: number): string => `${y}-${String(m).padStart(2, '0')}`;
export const monthKey = (day: string): string => day.slice(0, 7);
export const monthEnd = (key: string): string => { const { y, m } = parse(key); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };

export function monthName(key: string, today: string): string {
  const { y, m } = parse(key);
  const name = MONTH_NAMES[m - 1] ?? key;
  return y === Number(today.slice(0, 4)) ? name : `${name} ${y}`;
}

/**
 * The months BEFORE the current one that the program has actually been used in, newest first (at most `max`).
 * `firstDay` is the day of the very first profit entry; nothing earlier is offered, so the owner can never compare with a month that does not exist.
 */
export function previousMonths(firstDay: string | null, today: string, max = 24): MonthOption[] {
  if (!firstDay) return [];
  const first = monthKey(firstDay);
  let { y, m } = parse(monthKey(today));
  const out: MonthOption[] = [];
  while (out.length < max) {
    m -= 1;
    if (m === 0) { m = 12; y -= 1; }
    const key = keyOf(y, m);
    if (key < first) break;
    out.push({ key, name: monthName(key, today) });
  }
  return out;
}

/** The same stretch of `key`'s month as "this month so far": if today is the 21st, that is its 1st–21st (cut at the month's end). */
export function sameSpan(key: string, today: string): { from: string; to: string } {
  const from = `${key}-01`;
  const to = addDays(from, Number(today.slice(8, 10)) - 1);
  const end = monthEnd(key);
  return { from, to: to > end ? end : to };
}
