import { REPAIR_STATUSES, type RepairStatus } from '@shared/types/enums';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { REPAIR_STATUS_LABEL, STATUS_STYLE } from '@/lib/labels';
import { formatEgp } from '@/lib/money';
import { useState } from 'react';
import { useSettings } from '@/modules/settings/hooks/useSettings';
import { useRepair, useRepairList } from '../hooks/useRepairs';
import { ReadyDialog } from './ReadyDialog';
import { RepairCard } from './RepairCard';

const DELIVERED_SHOWN = 10;   // the delivered column is a recent-history strip; the full history is the table
const ACTIVE_LIMIT = 100;
const EMPTY: Record<RepairStatus, string> = {
  in_repair: 'مفيش أجهزة تحت الصيانة دلوقتي ✨',
  ready: 'مفيش أجهزة مستنية عملاءها',
  delivered: 'لا توجد عمليات تسليم بعد',
};

/** Opens the «ready» step for a card: loads the repair's details first (the step needs its current parts/labor), then shows it. */
function ReadyHost({ id, onClose }: { id: number; onClose: () => void }) {
  const q = useRepair(id);
  return q.data ? <ReadyDialog details={q.data} open onOpenChange={(o) => { if (!o) onClose(); }} /> : null;
}

function Column({ status, owing, q, wide, shop, onOpen, onReady, onShowTable }: {
  status: RepairStatus; owing: boolean; q: string; wide: boolean; shop: { name: string; phone: string };
  onOpen: (id: number) => void; onReady: (id: number) => void; onShowTable: (s: RepairStatus) => void;
}) {
  const list = useRepairList({ status, ...(owing ? { owing: true } : {}), ...(q ? { q } : {}), page: 1, pageSize: status === 'delivered' && !wide ? DELIVERED_SHOWN : ACTIVE_LIMIT });
  const rows = list.data?.rows ?? [];
  const total = list.data?.total ?? 0;
  const owed = rows.length === total ? rows.reduce((s, r) => s + r.remaining, 0) : 0;   // only when every row is loaded, so the sum is exact
  const filtered = !!(owing || q);

  return (
    <section aria-label={REPAIR_STATUS_LABEL[status]} className="min-w-0 space-y-3">
      <header className="flex items-center justify-between gap-2 rounded-xl bg-card px-3 py-2.5 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
        <div className="flex items-center gap-2 font-bold"><span className={cn('size-2 rounded-full', STATUS_STYLE[status].dot)} />{REPAIR_STATUS_LABEL[status]}</div>
        <div className="flex items-center gap-2">
          {status === 'ready' && owed > 0 && <span className="text-xs font-semibold text-warning">مستحق {formatEgp(owed)}</span>}
          <span className={cn('min-w-7 rounded-full px-2 py-0.5 text-center text-sm font-extrabold', STATUS_STYLE[status].badge)}>{total}</span>
        </div>
      </header>

      {list.isError ? <p role="alert" className="p-4 text-center text-sm text-danger">تعذّر التحميل: {list.error.message}</p>
        : list.isPending ? <p className="p-4 text-center text-sm text-muted">جارٍ التحميل…</p>
        : rows.length === 0 ? <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted">{filtered ? 'لا توجد نتائج مطابقة' : EMPTY[status]}</p>
        : <div className={cn('gap-3', wide ? 'grid sm:grid-cols-2 xl:grid-cols-3' : 'space-y-3')}>
            {rows.map((r) => <RepairCard key={r.id} r={r} shopName={shop.name} shopPhone={shop.phone} onOpen={onOpen} onReady={onReady} />)}
          </div>}

      {status === 'delivered' && !wide && total > rows.length && (
        <Button variant="ghost" size="sm" className="w-full" onClick={() => onShowTable('delivered')}>عرض كل المسلَّمة ({total}) في الجدول</Button>
      )}
    </section>
  );
}

/** The repairs as cards, one column per stage. A chosen status shows just its column (wider); search and «owing» apply to every column. */
export function RepairsBoard({ status, owing, q, onOpen, onShowTable }: {
  status: RepairStatus | undefined; owing: boolean; q: string; onOpen: (id: number) => void; onShowTable: (s: RepairStatus) => void;
}) {
  const settings = useSettings();
  const shop = { name: settings.data?.shopName ?? '', phone: settings.data?.shopPhone ?? '' };
  const [readyId, setReadyId] = useState<number | null>(null);
  const shown = status ? [status] : REPAIR_STATUSES;
  return (
    <>
      <div className={cn('grid items-start gap-4', shown.length === 1 ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-3')}>
        {shown.map((s) => <Column key={s} status={s} owing={owing} q={q} wide={shown.length === 1} shop={shop} onOpen={onOpen} onReady={setReadyId} onShowTable={onShowTable} />)}
      </div>
      {readyId !== null && <ReadyHost key={readyId} id={readyId} onClose={() => setReadyId(null)} />}
    </>
  );
}
