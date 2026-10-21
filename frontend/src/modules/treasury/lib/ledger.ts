import { formatDate } from '@/lib/dates';
import { addDays, cairoDay, dayStartIso } from './range';

export interface DatedRow { createdAt: string; amount: number }
export interface DayGroup<T extends DatedRow> { day: string; rows: T[]; net: number }

/** Rows arrive newest first; consecutive rows of the same Cairo calendar day become one group with that day's net movement. */
export function groupByDay<T extends DatedRow>(rows: T[]): DayGroup<T>[] {
  const groups: DayGroup<T>[] = [];
  for (const r of rows) {
    const day = cairoDay(new Date(r.createdAt).getTime());
    const last = groups[groups.length - 1];
    if (last && last.day === day) { last.rows.push(r); last.net += r.amount; }
    else groups.push({ day, rows: [r], net: r.amount });
  }
  return groups;
}

export function dayLabel(day: string, today: string): string {
  if (day === today) return 'اليوم';
  if (day === addDays(today, -1)) return 'أمس';
  return formatDate(dayStartIso(day));
}

/** The note repeats the reference ("عملية صيانة DV-0028" next to the DV-0028 link): show it only when it adds something. */
export function visibleNote(note: string | null, refLabel: string | null): string | null {
  if (!note || !note.trim()) return null;
  return refLabel && note.includes(refLabel) ? null : note;
}
