/** Date filters are picked as local (Cairo) calendar days and sent as UTC instants: [start of day, start of next day). */
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' });
export const cairoDay = (ms: number): string => fmt.format(new Date(ms));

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

/** "2026-10-31" + 1 → "2026-11-01" (pure calendar arithmetic, no time zone involved). */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export type RangePreset = 'all' | 'today' | 'last7' | 'month' | 'lastMonth';
export const RANGE_PRESET_LABEL: Record<RangePreset, string> = { all: 'الكل', today: 'اليوم', last7: 'آخر 7 أيام', month: 'هذا الشهر', lastMonth: 'الشهر الماضي' };

/** The calendar days (inclusive, Cairo) a quick-range button stands for, given today's Cairo day. null = no limit. */
export function presetRange(preset: RangePreset, today: string): { from: string | null; to: string | null } {
  switch (preset) {
    case 'all': return { from: null, to: null };
    case 'today': return { from: today, to: today };
    case 'last7': return { from: addDays(today, -6), to: today };
    case 'month': return { from: `${today.slice(0, 8)}01`, to: today };
    case 'lastMonth': {
      const thisMonthStart = `${today.slice(0, 8)}01`;
      const [y, m] = thisMonthStart.split('-').map(Number) as [number, number];
      return { from: new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10), to: addDays(thisMonthStart, -1) };
    }
  }
}

/** Which quick button the current from/to days correspond to; 'custom' when they match none (the owner picked his own dates). */
export function matchPreset(from: string | null, to: string | null, today: string): RangePreset | 'custom' {
  for (const p of Object.keys(RANGE_PRESET_LABEL) as RangePreset[]) {
    const r = presetRange(p, today);
    if (r.from === from && r.to === to) return p;
  }
  return 'custom';
}
