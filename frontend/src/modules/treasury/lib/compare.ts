import { formatEgp, type Piastres } from '@/lib/money';
import { addDays, presetRange } from './range';

export interface Trend { dir: 'up' | 'down' | 'same'; text: string }

/**
 * The same stretch of the previous month as "this month so far": if today is the 21st, that is the 1st–21st of last month
 * (cut at that month's end). Comparing a half-finished month with a whole one would always look like a drop.
 */
export function previousMonthSameSpan(today: string): { from: string; to: string } {
  const last = presetRange('lastMonth', today) as { from: string; to: string };
  const dayOfMonth = Number(today.slice(8, 10));
  const to = addDays(last.from, dayOfMonth - 1);
  return { from: last.from, to: to > last.to ? last.to : to };
}

const SUFFIX = 'عن نفس الفترة من الشهر الماضي';

/** null = nothing worth saying (no earnings in either period). */
export function compareEarned(current: Piastres, previous: Piastres): Trend | null {
  if (current === 0 && previous === 0) return null;
  if (previous > 0) {
    const pct = Math.round(((current - previous) / previous) * 100);
    if (pct === 0) return { dir: 'same', text: `مثل ${SUFFIX}` };
    return pct > 0 ? { dir: 'up', text: `↑ ${pct}% ${SUFFIX}` } : { dir: 'down', text: `↓ ${Math.abs(pct)}% ${SUFFIX}` };
  }
  // no earnings (or a net loss) in the previous span: a percentage would be meaningless, so say the difference in money
  const diff = current - previous;
  if (diff === 0) return { dir: 'same', text: `مثل ${SUFFIX}` };
  return diff > 0 ? { dir: 'up', text: `↑ ${formatEgp(diff)} أكثر ${SUFFIX}` } : { dir: 'down', text: `↓ ${formatEgp(-diff)} أقل ${SUFFIX}` };
}

export interface MonthCompare { dir: 'up' | 'down' | 'same' | 'none'; text: string; detail?: string }

/** This month so far against the same days of a month the owner picked. No earnings there → no percentage, just a plain sentence. */
export function compareWithMonth(current: Piastres, previous: Piastres, name: string, wholeMonth: Piastres = 0, day = 0): MonthCompare {
  if (previous <= 0) {
    // the same days had nothing, but the month as a whole did (its earnings came later in the month): say so instead of "no earnings"
    if (wholeMonth > 0) return { dir: 'none', text: `أرباح ${name} جاءت بعد اليوم ${day} منه`, detail: `(إجمالي الشهر ${formatEgp(wholeMonth)})` };
    return { dir: 'none', text: `لا توجد أرباح في ${name} للمقارنة` };
  }
  const detail = `(${formatEgp(previous)})`;
  const pct = Math.round(((current - previous) / previous) * 100);
  if (pct === 0) return { dir: 'same', text: `مثل ${name}`, detail };
  return pct > 0 ? { dir: 'up', text: `↑ ${pct}% عن ${name}`, detail } : { dir: 'down', text: `↓ ${Math.abs(pct)}% عن ${name}`, detail };
}
