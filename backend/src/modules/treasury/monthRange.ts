import { localDateKey } from '../../core/utils/dates';

/** The first instant (UTC ISO) whose Cairo date is `${y}-${mm}-01`. Egypt's UTC offset is +2 or +3 (DST), so we test both. */
function cairoMonthStart(year: number, month1: number): string {
  const key = `${year}-${String(month1).padStart(2, '0')}-01`;
  for (const offset of [2, 3]) {
    const t = Date.UTC(year, month1 - 1, 1, -offset);
    if (localDateKey(new Date(t).toISOString()) === key && localDateKey(new Date(t - 1).toISOString()) !== key) return new Date(t).toISOString();
  }
  return new Date(Date.UTC(year, month1 - 1, 1, -2)).toISOString();
}

/** [start, end) of the month that contains `now`, in the shop's local (Cairo) calendar. */
export function cairoMonthRange(now: Date = new Date()): { from: string; to: string } {
  const [y, m] = localDateKey(now.toISOString()).split('-').map(Number) as [number, number];
  return { from: cairoMonthStart(y, m), to: cairoMonthStart(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1) };
}
