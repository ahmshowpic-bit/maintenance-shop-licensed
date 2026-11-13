/**
 * Warranty on a whole repair (parts + labor). The owner sets the number of days when the device becomes ready; it runs from the
 * delivery day (Cairo time). Nothing is stored except the days: the state is worked out from deliveredAt, so it is always current.
 */
const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' });
const dayOf = (d: Date): string => DAY.format(d);                       // "2026-11-13"
const dayNumber = (day: string): number => { const [y, m, d] = day.split('-').map(Number) as [number, number, number]; return Date.UTC(y, m - 1, d) / 86_400_000; };

export const WARRANTY_PRESETS = [0, 7, 15, 30, 60, 90, 180] as const;

export type WarrantyState =
  | { kind: 'none' }                                   // no warranty given
  | { kind: 'pending'; days: number }                  // given, but the device is not delivered yet: it starts at delivery
  | { kind: 'active'; days: number; daysLeft: number; until: string }
  | { kind: 'expired'; days: number; until: string };

/** `until` is the LAST day covered (delivery day + days); on that day the warranty still holds, daysLeft = 0. */
export function warrantyState(r: { warrantyDays: number; deliveredAt: string | null }, now: Date = new Date()): WarrantyState {
  if (!r.warrantyDays) return { kind: 'none' };
  if (!r.deliveredAt) return { kind: 'pending', days: r.warrantyDays };
  const start = dayNumber(dayOf(new Date(r.deliveredAt)));
  const endNum = start + r.warrantyDays;
  const until = new Date(endNum * 86_400_000).toISOString().slice(0, 10);
  const daysLeft = endNum - dayNumber(dayOf(now));
  return daysLeft >= 0 ? { kind: 'active', days: r.warrantyDays, daysLeft, until } : { kind: 'expired', days: r.warrantyDays, until };
}

export const warrantyLabel = (days: number): string => (days === 0 ? 'بدون ضمان' : days === 1 ? 'يوم واحد' : days === 2 ? 'يومان' : days <= 10 ? `${days} أيام` : `${days} يوماً`);

/** Short text for a card / list: null when there is nothing worth showing. */
export function warrantyBadge(s: WarrantyState): { text: string; tone: 'success' | 'warning' | 'muted' } | null {
  switch (s.kind) {
    case 'none': return null;
    case 'pending': return { text: `ضمان ${warrantyLabel(s.days)}`, tone: 'muted' };
    case 'active': return { text: s.daysLeft === 0 ? 'الضمان ينتهي اليوم' : `ضمان ساري · باقي ${s.daysLeft === 1 ? 'يوم' : s.daysLeft <= 10 ? `${s.daysLeft} أيام` : `${s.daysLeft} يوم`}`, tone: s.daysLeft <= 3 ? 'warning' : 'success' };
    case 'expired': return { text: 'انتهى الضمان', tone: 'muted' };
  }
}
