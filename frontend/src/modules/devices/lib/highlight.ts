import type { RepairListRow } from '@shared/types/repairs';
import { STUCK_AFTER_DAYS } from '@/modules/notifications/lib/alerts';
import { ageInDays } from '../components/RepairCard';

/**
 * «Take me to the devices this number is about». A notification or a dashboard figure counts SOME of the devices of a status
 * (the late ones, the ones received in a month…), while the board lists them all. The link carries `hl=` in the URL and the
 * board blinks exactly the devices that were counted:
 *   hl=late                      still in repair for STUCK_AFTER_DAYS or more (the «متأخر» notification)
 *   hl=all                       every device shown (the «جاهز للتسليم» notification counts all of them)
 *   hl=month&hlMonth=&hlFrom=&hlTo=[&hlFailed=0|1]   received in that month — [from, to) exactly like the dashboard's counters
 */
export interface Highlight { test: (r: RepairListRow) => boolean }

/** The dashboard's month range (from inclusive, to exclusive; ISO) as a link query. */
export const monthQuery = (m: { key: string; from: string; to: string }, failed?: boolean): string =>
  `hl=month&hlMonth=${encodeURIComponent(m.key)}&hlFrom=${encodeURIComponent(m.from)}&hlTo=${encodeURIComponent(m.to)}${failed === undefined ? '' : `&hlFailed=${failed ? 1 : 0}`}`;

export function parseHighlight(p: URLSearchParams): Highlight | null {
  switch (p.get('hl')) {
    case 'late':
      return { test: (r) => r.status === 'in_repair' && ageInDays(r.receivedAt) >= STUCK_AFTER_DAYS };
    case 'all':
      return { test: () => true };
    case 'month': {
      const key = p.get('hlMonth') ?? '';
      const from = Date.parse(p.get('hlFrom') ?? '');
      const to = Date.parse(p.get('hlTo') ?? '');
      if (!/^\d{4}-\d{2}$/.test(key) || Number.isNaN(from) || Number.isNaN(to)) return null;
      const failed = p.get('hlFailed');   // delivered tile = repaired ones (0), «تعذّر الإصلاح» tile = unrepaired ones (1)
      return { test: (r) => { const t = Date.parse(r.receivedAt); return t >= from && t < to && (failed === null || r.isFailed === (failed === '1')); } };
    }
    default:
      return null;
  }
}
