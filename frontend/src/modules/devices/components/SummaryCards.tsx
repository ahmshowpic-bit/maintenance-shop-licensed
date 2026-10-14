import type { RepairStatus } from '@shared/types/enums';
import { cn } from '@/lib/cn';
import { REPAIR_STATUS_LABEL, STATUS_ORDER, STATUS_STYLE } from '@/lib/labels';
import { formatEgp } from '@/lib/money';
import { useRepairSummary } from '../hooks/useRepairs';

/** Counts per state (click = filter) + what customers still owe (click = only repairs with a balance). */
export function SummaryCards({ status, owing, onStatus, onOwing }: {
  status: RepairStatus | undefined; owing: boolean; onStatus: (s: RepairStatus | undefined) => void; onOwing: (v: boolean) => void;
}) {
  const { data } = useRepairSummary();
  const card = 'flex flex-col gap-1 rounded-xl border bg-card px-4 py-3 text-start shadow-[0_1px_2px_rgba(16,24,40,0.04)] transition-colors';
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="ملخص العمليات">
      {STATUS_ORDER.map((s) => (
        <button key={s} type="button" aria-pressed={status === s} onClick={() => onStatus(status === s ? undefined : s)} className={cn(card, status === s ? 'border-primary ring-1 ring-primary' : 'border-border hover:border-primary/50')}>
          <span className="flex items-center gap-2 text-xs text-muted"><span className={cn('size-2 rounded-full', STATUS_STYLE[s].dot)} />{REPAIR_STATUS_LABEL[s]}</span>
          <span className="text-2xl font-extrabold">{data ? data.byStatus[s] : '—'}</span>
        </button>
      ))}
      <button type="button" aria-pressed={owing} onClick={() => onOwing(!owing)} className={cn(card, owing ? 'border-warning ring-1 ring-warning' : 'border-border hover:border-warning/60')}>
        <span className="text-xs text-muted">متبقي عند العملاء</span>
        <span className="text-2xl font-extrabold text-warning">{data ? formatEgp(data.outstandingTotal) : '—'}</span>
      </button>
    </div>
  );
}
