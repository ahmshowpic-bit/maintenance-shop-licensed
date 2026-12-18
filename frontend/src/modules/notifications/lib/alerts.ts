import type { RepairListRow } from '@shared/types/repairs';
import { ageInDays, ageLabel } from '@/modules/devices/components/RepairCard';
import { formatEgp } from '@/lib/money';

export type AlertTone = 'danger' | 'warning' | 'success';
export interface SmartAlert {
  id: 'stuck' | 'ready' | 'stock' | 'suppliers' | 'debtors';
  tone: AlertTone;
  title: string;
  /** Short text shown next to the big number tile (no number in it): «أجهزة متأخرة». */
  label: string;
  detail: string;
  /** Where the card leads. */
  to: string;
  /** Used to detect that something got worse (more devices, older, redder). */
  count: number;
}

export const STUCK_AFTER_DAYS = 3;     // a device still in repair after this many days is "piling up"
export const URGENT_AFTER_DAYS = 7;    // …and urgent after this many

export const TONE_RANK: Record<AlertTone, number> = { success: 1, warning: 2, danger: 3 };

const pick = (n: number, one: string, two: string, few: string, many: string) => (n === 1 ? one : n === 2 ? two : n <= 10 ? few.replace('#', String(n)) : many.replace('#', String(n)));
const devicesWord = (n: number) => pick(n, 'جهاز واحد', 'جهازان', '# أجهزة', '# جهازًا');
const adj = (n: number, one: string, two: string, many: string) => (n === 1 ? one : n === 2 ? two : many);

const since = (days: number) => (days === 0 ? 'استُلم اليوم' : `الأقدم: ${ageLabel(days)}`);
const oldest = (rows: RepairListRow[]) => rows.reduce((m, r) => Math.max(m, ageInDays(r.receivedAt)), 0);
const deviceName = (r: RepairListRow) => [r.deviceType, r.deviceModel].filter(Boolean).join(' ').trim();
/** «الأقدم: OPPO A54 · 26 يوم» — names the device that has waited longest, so the card says what to open. */
function oldestLine(rows: RepairListRow[]): string {
  const top = rows.reduce((a, r) => (ageInDays(r.receivedAt) > ageInDays(a.receivedAt) ? r : a), rows[0]!);
  const days = ageInDays(top.receivedAt);
  const name = deviceName(top);
  if (days === 0) return name ? `${name} · استُلم اليوم` : 'استُلم اليوم';
  return name ? `الأقدم: ${name} · ${ageLabel(days)}` : since(days);
}

export interface AlertInput {
  inRepair: RepairListRow[]; ready: RepairListRow[]; readyAllLoaded: boolean;
  debtors: { count: number; total: number };
  /** Optional: when these numbers are not known (yet), their cards are simply left out. */
  stock?: { out: number; low: number };
  suppliers?: { count: number; total: number };
}

/** Pure: turns the shop's numbers into the cards worth showing, most urgent first. Nothing to report → empty list. */
export function buildAlerts({ inRepair, ready, readyAllLoaded, debtors, stock, suppliers }: AlertInput): SmartAlert[] {
  const out: SmartAlert[] = [];

  const stuck = inRepair.filter((r) => ageInDays(r.receivedAt) >= STUCK_AFTER_DAYS);
  if (stuck.length > 0) {
    const days = oldest(stuck);
    const n = stuck.length;
    out.push({
      id: 'stuck', tone: days >= URGENT_AFTER_DAYS ? 'danger' : 'warning', count: n, to: '/repairs?status=in_repair&hl=late',
      title: `${devicesWord(n)} ${adj(n, 'متأخر', 'متأخران', 'متأخرة')}`,
      label: n === 1 ? 'جهاز متأخر' : 'أجهزة متأخرة',
      detail: oldestLine(stuck),
    });
  }

  if (ready.length > 0) {
    const days = oldest(ready);
    const n = ready.length;
    const owed = readyAllLoaded ? ready.reduce((s, r) => s + Math.max(r.remaining, 0), 0) : 0;
    out.push({
      id: 'ready', tone: days >= URGENT_AFTER_DAYS ? 'danger' : days >= STUCK_AFTER_DAYS ? 'warning' : 'success', count: n, to: '/repairs?status=ready&hl=all',
      title: `${devicesWord(n)} ${adj(n, 'جاهز', 'جاهزان', 'جاهزة')} للتسليم`,
      label: n === 1 ? 'جهاز جاهز' : 'أجهزة جاهزة',
      detail: owed > 0 ? `${oldestLine(ready)} · مستحق ${formatEgp(owed)}` : oldestLine(ready),
    });
  }

  if (stock && stock.out + stock.low > 0) {
    const outOfStock = stock.out > 0;
    const n = outOfStock ? stock.out : stock.low;
    out.push({
      id: 'stock', tone: 'warning', count: n, to: `/inventory?status=${outOfStock ? 'out' : 'low'}`,
      title: outOfStock ? `${pick(n, 'صنف واحد نافد', 'صنفان نافدان', '# أصناف نافدة', '# صنفًا نافدًا')}` : `${pick(n, 'صنف واحد قارب على النفاد', 'صنفان قاربا على النفاد', '# أصناف قاربت على النفاد', '# صنفًا قارب على النفاد')}`,
      label: outOfStock ? (n === 1 ? 'صنف نافد' : 'أصناف نافدة') : (n === 1 ? 'صنف قارب على النفاد' : 'أصناف قاربت على النفاد'),
      detail: outOfStock && stock.low > 0 ? `و${stock.low} قاربت على النفاد` : 'يلزم إعادة تعبئة المخزون',
    });
  }

  if (suppliers && suppliers.count > 0) {
    const n = suppliers.count;
    out.push({
      id: 'suppliers', tone: 'warning', count: n, to: '/suppliers?owing=1',
      title: pick(n, 'مورد واحد له مبلغ مستحق', 'موردان لهما مبالغ مستحقة', '# موردين لهم مبالغ مستحقة', '# موردًا لهم مبالغ مستحقة'),
      label: n === 1 ? 'مورد له مبلغ مستحق' : 'موردون لهم مبالغ مستحقة',
      detail: `الإجمالي ${formatEgp(suppliers.total)}`,
    });
  }

  if (debtors.count > 0) {
    const n = debtors.count;
    out.push({
      id: 'debtors', tone: 'warning', count: n, to: '/customers?owing=1',
      title: pick(n, 'عميل واحد لديه مبلغ متبقٍ', 'عميلان لديهما مبالغ متبقية', '# عملاء لديهم مبالغ متبقية', '# عميلًا لديهم مبالغ متبقية'),
      label: n === 1 ? 'عميل لديه مبلغ متبقٍ' : 'عملاء لديهم مبالغ متبقية',
      detail: `الإجمالي ${formatEgp(debtors.total)}`,
    });
  }

  return out.sort((a, b) => TONE_RANK[b.tone] - TONE_RANK[a.tone]);
}

/** True when the new list contains something the old one did not: a new card, a bigger count, or a redder tone. */
export function gotWorse(prev: Map<string, { count: number; rank: number }>, next: SmartAlert[]): SmartAlert | null {
  return next.find((a) => {
    const p = prev.get(a.id);
    return !p || a.count > p.count || TONE_RANK[a.tone] > p.rank;
  }) ?? null;
}
