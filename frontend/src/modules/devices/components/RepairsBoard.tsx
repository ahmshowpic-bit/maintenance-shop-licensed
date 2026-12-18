import { REPAIR_STATUSES, type RepairStatus } from '@shared/types/enums';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { REPAIR_STATUS_LABEL } from '@/lib/labels';
import { formatEgp } from '@/lib/money';
import { useSettings } from '@/modules/settings/hooks/useSettings';
import { useRepair, useRepairList } from '../hooks/useRepairs';
import type { Highlight } from '../lib/highlight';
import { STATUS_THEME } from '../lib/statusTheme';
import { FailedRepairDialog } from './FailedRepairDialog';
import { ReadyDialog } from './ReadyDialog';
import { RepairCard } from './RepairCard';
import { ErrorState } from '@/components/ErrorState';

const ACTIVE_LIMIT = 100;      // devices still in the shop: practically all of them
const HISTORY_LIMIT = 10;      // the delivered column starts as a recent-history strip…
const MORE_STEP = 20;          // …and «عرض المزيد» reveals older ones
const MAX_LIMIT = 200;         // the server's page-size ceiling
const EMPTY: Record<RepairStatus, string> = {
  in_repair: 'لا توجد أجهزة قيد الصيانة الآن',
  ready: 'لا توجد أجهزة بانتظار عملائها',
  delivered: 'لا توجد عمليات تسليم بعد',
};

/** Opens the «ready» step for a card: loads the repair's details first (the step needs its current parts/labor), then shows it. */
function ReadyHost({ id, onClose }: { id: number; onClose: () => void }) {
  const q = useRepair(id);
  return q.data ? <ReadyDialog details={q.data} open onOpenChange={(o) => { if (!o) onClose(); }} /> : null;
}

/** Same idea for «تعذّر الإصلاح»: load the repair's details (its parts and payments decide what the step shows), then open it. */
function FailedHost({ id, onClose }: { id: number; onClose: () => void }) {
  const q = useRepair(id);
  return q.data ? <FailedRepairDialog details={q.data} open onOpenChange={(o) => { if (!o) onClose(); }} /> : null;
}

function Column({ status, owing, quick, q, wide, shop, highlight, onOpen, onReady, onFailed }: {
  status: RepairStatus; owing: boolean; quick: boolean; q: string; wide: boolean; shop: { name: string; phone: string }; highlight: Highlight | null;
  onOpen: (id: number) => void; onReady: (id: number) => void; onFailed: (id: number) => void;
}) {
  const theme = STATUS_THEME[status];
  const [limit, setLimit] = useState(status === 'delivered' && !wide ? HISTORY_LIMIT : ACTIVE_LIMIT);
  const list = useRepairList({ status, ...(owing ? { owing: true } : {}), ...(quick ? { quick: true } : {}), ...(q ? { q } : {}), page: 1, pageSize: limit });
  // devices still in the shop: oldest first, today's arrivals last (the delivered column keeps newest-first history)
  const rows = useMemo(() => {
    const r = list.data?.rows ?? [];
    return status === 'delivered' ? r : [...r].sort((a, b) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt) || a.id - b.id);
  }, [list.data, status]);
  const total = list.data?.total ?? 0;
  // sent here by a notification: bring the first blinking card into view once the cards are on screen
  const flashCount = highlight ? rows.filter(highlight.test).length : 0;
  useEffect(() => {
    if (flashCount === 0) return undefined;
    const t = setTimeout(() => document.querySelector('[data-flash="1"]')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 150);
    return () => clearTimeout(t);
  }, [flashCount, highlight]);
  const owed = rows.length === total ? rows.reduce((s, r) => s + Math.max(r.remaining, 0), 0) : 0;   // only when every row is loaded, so the sum is exact
  const filtered = !!(owing || quick || q);

  return (
    <section aria-label={REPAIR_STATUS_LABEL[status]} className={cn('min-w-0 space-y-3 rounded-2xl p-2.5', theme.lane)}>
      <header className={cn('flex items-center justify-between gap-2 rounded-xl px-3 py-2.5 shadow-sm', theme.header)}>
        <div className="flex items-center gap-2 text-lg font-extrabold"><theme.Icon size={19} aria-hidden="true" />{REPAIR_STATUS_LABEL[status]}</div>
        <div className="flex items-center gap-2">
          {status === 'ready' && owed > 0 && <span className="text-xs font-semibold text-white/90">مستحق {formatEgp(owed)}</span>}
          <span className="min-w-8 rounded-full bg-white/25 px-2 py-0.5 text-center text-base font-extrabold">{total}</span>
        </div>
      </header>

      {list.isError ? <ErrorState title="تعذّر تحميل عمليات الصيانة." error={list.error} onRetry={() => void list.refetch()} retrying={list.isFetching} />
        : list.isPending ? <p className="p-4 text-center text-sm text-muted">جارٍ التحميل…</p>
        : rows.length === 0 ? <p className="rounded-xl border border-dashed border-border bg-card/60 p-6 text-center text-sm text-muted">{filtered ? 'لا توجد نتائج مطابقة' : EMPTY[status]}</p>
        : <div className={cn('gap-3', wide ? 'grid sm:grid-cols-2 xl:grid-cols-3' : 'space-y-3')}>
            {rows.map((r) => <RepairCard key={r.id} r={r} flash={!!highlight && highlight.test(r)} shopName={shop.name} shopPhone={shop.phone} onOpen={onOpen} onReady={onReady} onFailed={onFailed} />)}
          </div>}

      {total > rows.length && limit < MAX_LIMIT && (
        <Button variant="ghost" size="sm" className="w-full bg-card/70" onClick={() => setLimit((l) => Math.min(l + MORE_STEP, MAX_LIMIT))}>عرض المزيد ({total - rows.length})</Button>
      )}
    </section>
  );
}

/** The repairs as cards, one colored column per stage. A chosen status shows just its column (wider); search and «owing» apply to every column. */
export function RepairsBoard({ status, owing, quick, q, highlight, onOpen }: {
  status: RepairStatus | undefined; highlight: Highlight | null; owing: boolean; /** only «طياري» jobs (they all live in the delivered column) */ quick: boolean; q: string; onOpen: (id: number) => void;
}) {
  const settings = useSettings();
  const shop = { name: settings.data?.shopName ?? '', phone: settings.data?.shopPhone ?? '' };
  const [readyId, setReadyId] = useState<number | null>(null);
  const [failedId, setFailedId] = useState<number | null>(null);
  const shown: readonly RepairStatus[] = status ? [status] : quick ? ['delivered'] : REPAIR_STATUSES;
  return (
    <>
      <div className={cn('grid items-start gap-4', shown.length === 1 ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-3')}>
        {shown.map((s) => <Column key={`${s}-${shown.length}`} status={s} owing={owing} quick={quick} q={q} wide={shown.length === 1} shop={shop} highlight={highlight} onOpen={onOpen} onReady={setReadyId} onFailed={setFailedId} />)}
      </div>
      {readyId !== null && <ReadyHost key={readyId} id={readyId} onClose={() => setReadyId(null)} />}
      {failedId !== null && <FailedHost key={failedId} id={failedId} onClose={() => setFailedId(null)} />}
    </>
  );
}
