import type { StockStatus } from '@shared/types/enums';
import { cn } from '@/lib/cn';
import { formatEgp } from '@/lib/money';
import { useStockStats } from '../hooks/useInventory';

/** Totals at a glance. «منخفض» and «نافد» are filters: click to list only those items. */
export function StockSummary({ status, onStatus }: { status: StockStatus | undefined; onStatus: (s: StockStatus | undefined) => void }) {
  const { data } = useStockStats();
  const card = 'flex flex-col gap-1 rounded-xl border bg-card px-4 py-3 text-start shadow-[0_1px_2px_rgba(16,24,40,0.04)] transition-colors';
  const plain = `${card} border-border`;
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-5" aria-label="ملخص المخزون">
      <div className={plain}><span className="text-xs text-muted">عدد الأصناف</span><span className="text-2xl font-extrabold">{data ? data.distinctItems : '—'}</span></div>
      <div className={plain}><span className="text-xs text-muted">إجمالي القطع</span><span className="text-2xl font-extrabold">{data ? data.totalPieces : '—'}</span></div>
      <div className={plain}><span className="text-xs text-muted">قيمة المخزون (بسعر الجملة)</span><span className="text-xl font-extrabold">{data ? formatEgp(data.inventoryValue) : '—'}</span></div>
      <button type="button" aria-pressed={status === 'low'} onClick={() => onStatus(status === 'low' ? undefined : 'low')} className={cn(card, status === 'low' ? 'border-warning ring-1 ring-warning' : 'border-border hover:border-warning/60')}>
        <span className="text-xs text-muted">منخفض</span><span className="text-2xl font-extrabold text-warning">{data ? data.lowStock : '—'}</span>
      </button>
      <button type="button" aria-pressed={status === 'out'} onClick={() => onStatus(status === 'out' ? undefined : 'out')} className={cn(card, status === 'out' ? 'border-danger ring-1 ring-danger' : 'border-border hover:border-danger/60')}>
        <span className="text-xs text-muted">نافد</span><span className="text-2xl font-extrabold text-danger">{data ? data.outOfStock : '—'}</span>
      </button>
    </div>
  );
}
