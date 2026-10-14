import { cn } from '@/lib/cn';
import { formatEgp, type Piastres } from '@/lib/money';

/** Big balance card + small month figures. `tone` colours the main number. */
export function BalanceCard({ title, value, tone, loading }: { title: string; value: Piastres | undefined; tone?: 'danger' | 'success'; loading?: boolean }) {
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-border bg-card px-4 py-3 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
      <span className="text-xs text-muted">{title}</span>
      <span className={cn('text-2xl font-extrabold', tone === 'danger' && 'text-danger', tone === 'success' && 'text-success')}>{loading || value === undefined ? '—' : formatEgp(value)}</span>
    </div>
  );
}
