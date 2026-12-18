import { cn } from '@/lib/cn';
import { formatEgp } from '@/lib/money';
import { useRepairSummary } from '../hooks/useRepairs';

/** What customers still owe, as a compact filter button (click = show only repairs with a balance). The per-stage counts live in the column headers. */
export function OwingFilter({ owing, onOwing }: { owing: boolean; onOwing: (v: boolean) => void }) {
  const { data } = useRepairSummary();
  return (
    <button type="button" aria-pressed={owing} onClick={() => onOwing(!owing)} title="عرض العمليات ذات المبلغ المتبقي فقط"
      className={cn('flex h-10 items-center gap-2 rounded-lg border px-3 text-sm font-semibold transition-colors',
        owing ? 'border-warning bg-warning-soft text-warning ring-1 ring-warning' : 'border-border bg-card text-muted hover:border-warning/60 hover:text-warning')}>
      <span>متبقي عند العملاء</span>
      <span className="font-extrabold text-warning">{data ? formatEgp(data.outstandingTotal) : '—'}</span>
    </button>
  );
}
