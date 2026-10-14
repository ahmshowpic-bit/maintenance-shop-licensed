/** Date filters are picked as local (Cairo) calendar days and sent as UTC instants: [start of day, start of next day). */
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' });
const cairoDay = (ms: number): string => fmt.format(new Date(ms));

/** "2026-10-10" → the UTC ISO instant at which that day starts in Cairo (UTC+2 in winter, +3 in summer). */
export function dayStartIso(day: string): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  for (const offset of [2, 3]) {
    const t = Date.UTC(y, m - 1, d, -offset);
    if (cairoDay(t) === day && cairoDay(t - 1) !== day) return new Date(t).toISOString();
  }
  return new Date(Date.UTC(y, m - 1, d, -2)).toISOString();
}

/** The instant the day AFTER `day` starts — an exclusive upper bound that includes the whole of `day`. */
export function nextDayStartIso(day: string): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return dayStartIso(new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10));
}

export const isDay = (s: string | null): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
