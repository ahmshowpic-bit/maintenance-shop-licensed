/** All timestamps are stored as ISO-8601 UTC. Convert to Africa/Cairo only for display/grouping. */
export const nowIso = (): string => new Date().toISOString();
export const isIso = (s: string): boolean => !Number.isNaN(Date.parse(s)) && /^\d{4}-\d{2}-\d{2}/.test(s);

/** "2026-10-01" in the shop's local timezone (for monthly reports / day grouping). */
export function localDateKey(iso: string, timeZone = 'Africa/Cairo'): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(iso));
}
