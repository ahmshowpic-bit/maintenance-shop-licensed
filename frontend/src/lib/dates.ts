const TZ = 'Africa/Cairo';
const dateTime = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
const dateOnly = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' });

const timeOnly = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true });

export const formatTime = (iso: string): string => timeOnly.format(new Date(iso));
export const formatDateTime = (iso: string): string => dateTime.format(new Date(iso));
export const formatDate = (iso: string): string => dateOnly.format(new Date(iso));

const monthParts = new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: 'numeric' });
const MONTH_NAMES = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

/** The calendar month (Cairo time) of a timestamp as a comparable number: year * 12 + month index. */
function monthIndex(d: Date): { idx: number; month: number } {
  const p = monthParts.formatToParts(d);
  const y = Number(p.find((x) => x.type === 'year')?.value);
  const m = Number(p.find((x) => x.type === 'month')?.value);
  return { idx: y * 12 + (m - 1), month: m - 1 };
}

export type MonthTag = { label: string; kind: 'current' | 'previous' | 'older' };

/** «هذا الشهر» / «الشهر الماضي» for a timestamp, relative to now; older ones get their month name. */
export function monthTag(iso: string, now: Date = new Date()): MonthTag {
  const t = monthIndex(new Date(iso));
  const diff = monthIndex(now).idx - t.idx;
  if (diff <= 0) return { label: 'هذا الشهر', kind: 'current' };
  if (diff === 1) return { label: 'الشهر الماضي', kind: 'previous' };
  return { label: MONTH_NAMES[t.month] ?? '', kind: 'older' };
}
