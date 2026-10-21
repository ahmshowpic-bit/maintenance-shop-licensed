import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { formatEgp, type Piastres } from '@/lib/money';

/** Big balance card + small month figures. `tone` colours the main number; `info` is an ⓘ explanation next to the title; `footer` a small line under the number. */
export function BalanceCard({ title, value, tone, loading, info, footer }: {
  title: string; value: Piastres | undefined; tone?: 'danger' | 'success'; loading?: boolean; info?: ReactNode; footer?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-border bg-card px-4 py-3 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
      <span className="flex items-center gap-1.5 text-xs text-muted">{title}{info}</span>
      <span className={cn('text-2xl font-extrabold', tone === 'danger' && 'text-danger', tone === 'success' && 'text-success')}>{loading || value === undefined ? '—' : formatEgp(value)}</span>
      {footer}
    </div>
  );
}
