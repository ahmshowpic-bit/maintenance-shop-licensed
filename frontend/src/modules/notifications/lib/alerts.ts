import type { RepairListRow } from '@shared/types/repairs';
import { ageInDays, ageLabel } from '@/modules/devices/components/RepairCard';
import { formatEgp } from '@/lib/money';
import { adjClips, customersClips, devicesClips, PAUSE, type ClipKey } from './voiceClips';

export type AlertTone = 'danger' | 'warning' | 'success';
export interface SmartAlert {
  id: 'stuck' | 'ready' | 'debtors';
  tone: AlertTone;
  title: string;
  detail: string;
  /** Where the card leads. */
  to: string;
  /** Used to detect that something got worse (more devices, older, redder). */
  count: number;
  /** One sentence for the voice. Deliberately free of dates and ages, so it is true at any time. */
  speech: string;
  /** The same sentence as pre-recorded clips (see voiceClips.ts); `speech` is the fallback when a clip is missing. */
  clips: ClipKey[];
}

export const STUCK_AFTER_DAYS = 3;     // a device still in repair after this many days is "piling up"
export const URGENT_AFTER_DAYS = 7;    // …and urgent after this many

export const TONE_RANK: Record<AlertTone, number> = { success: 1, warning: 2, danger: 3 };

const pick = (n: number, one: string, two: string, few: string, many: string) => (n === 1 ? one : n === 2 ? two : n <= 10 ? few.replace('#', String(n)) : many.replace('#', String(n)));
const devicesWord = (n: number) => pick(n, 'جهاز واحد', 'جهازان', '# أجهزة', '# جهازًا');
const adj = (n: number, one: string, two: string, many: string) => (n === 1 ? one : n === 2 ? two : many);

const since = (days: number) => (days === 0 ? 'استُلم اليوم' : `أقدمها منذ ${ageLabel(days)}`);
const oldest = (rows: RepairListRow[]) => rows.reduce((m, r) => Math.max(m, ageInDays(r.receivedAt)), 0);

export interface AlertInput {
  inRepair: RepairListRow[]; ready: RepairListRow[]; readyAllLoaded: boolean;
  debtors: { count: number; total: number };
}

/** Pure: turns the shop's numbers into the cards worth showing, most urgent first. Nothing to report → empty list. */
export function buildAlerts({ inRepair, ready, readyAllLoaded, debtors }: AlertInput): SmartAlert[] {
  const out: SmartAlert[] = [];

  const stuck = inRepair.filter((r) => ageInDays(r.receivedAt) >= STUCK_AFTER_DAYS);
  if (stuck.length > 0) {
    const days = oldest(stuck);
    const n = stuck.length;
    out.push({
      id: 'stuck', tone: days >= URGENT_AFTER_DAYS ? 'danger' : 'warning', count: n, to: '/repairs?status=in_repair',
      title: `${devicesWord(n)} ${adj(n, 'متأخر', 'متأخران', 'متأخرة')} قيد الإصلاح`,
      detail: since(days),
      speech: `تنبيه. ${devicesWord(n)} ${adj(n, 'متأخر', 'متأخران', 'متأخرة')} قيد الإصلاح`,
      clips: ['alert', ...devicesClips(n), ...adjClips(n, 'late'), 'in_repair'],
    });
  }

  if (ready.length > 0) {
    const days = oldest(ready);
    const n = ready.length;
    const owed = readyAllLoaded ? ready.reduce((s, r) => s + r.remaining, 0) : 0;
    out.push({
      id: 'ready', tone: days >= URGENT_AFTER_DAYS ? 'danger' : days >= STUCK_AFTER_DAYS ? 'warning' : 'success', count: n, to: '/repairs?status=ready',
      title: `${devicesWord(n)} ${adj(n, 'جاهز', 'جاهزان', 'جاهزة')} للتسليم`,
      detail: owed > 0 ? `${since(days)} · مستحق ${formatEgp(owed)}` : since(days),
      speech: `${devicesWord(n)} ${adj(n, 'جاهز', 'جاهزان', 'جاهزة')} في انتظار العميل`,
      clips: [...devicesClips(n), ...adjClips(n, 'ready'), 'waiting'],
    });
  }

  if (debtors.count > 0) {
    const n = debtors.count;
    out.push({
      id: 'debtors', tone: 'warning', count: n, to: '/customers?owing=1',
      title: pick(n, 'عميل واحد عليه مبلغ', 'عميلان عليهما مبالغ', '# عملاء عليهم مبالغ', '# عميلًا عليهم مبالغ'),
      detail: `الإجمالي ${formatEgp(debtors.total)}`,
      speech: `${pick(n, 'عميل واحد عليه مبلغ', 'عميلان عليهما مبالغ', '# عملاء عليهم مبالغ', '# عميلًا عليهم مبالغ')} مستحقة للمحل`,
      clips: [...customersClips(n), 'owed'],
    });
  }

  return out.sort((a, b) => TONE_RANK[b.tone] - TONE_RANK[a.tone]);
}

/** All the alerts as one spoken message (most urgent first, a short pause between sentences). */
export function combineAlerts(list: SmartAlert[]): { speech: string; clips: ClipKey[] } {
  return { speech: list.map((a) => a.speech).join('. '), clips: list.flatMap((a, i) => (i === 0 ? a.clips : [PAUSE, ...a.clips])) };
}

/** True when the new list contains something the old one did not: a new card, a bigger count, or a redder tone. */
export function gotWorse(prev: Map<string, { count: number; rank: number }>, next: SmartAlert[]): SmartAlert | null {
  return next.find((a) => {
    const p = prev.get(a.id);
    return !p || a.count > p.count || TONE_RANK[a.tone] > p.rank;
  }) ?? null;
}
