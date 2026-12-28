import { ITEM_KIND_LABEL, type ItemKind } from '@shared/types/enums';
import type { ToolRow } from '@shared/types/inventory';
import { ChevronLeft, ChevronRight, Plus, Search, ShoppingCart } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { ErrorState } from '@/components/ErrorState';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/dates';
import { formatEgp } from '@/lib/money';
import { useDebounced } from '@/modules/devices/hooks/useDebounced';
import { AddToolDialog } from '../components/AddToolDialog';
import { BuyToolDialog } from '../components/BuyToolDialog';
import { useToolList, useToolStats } from '../hooks/useTools';

const PAGE_SIZE = 25;
type Filter = 'all' | 'tool' | 'consumable' | 'low';
const FILTERS: Array<{ value: Filter; label: string }> = [
  { value: 'all', label: 'الكل' }, { value: 'tool', label: 'أدوات' },
  { value: 'consumable', label: 'مواد استهلاكية' }, { value: 'low', label: 'نواقص' },
];

const KIND_STYLE: Record<ItemKind, string> = {
  part: 'bg-slate-100 text-slate-600', tool: 'bg-indigo-50 text-indigo-700', consumable: 'bg-amber-50 text-amber-700',
};

const isLow = (r: ToolRow): boolean => r.quantity <= r.minQuantity;

/** One counter of the four at the top. */
function Counter({ label, hint, value, alert }: { label: string; hint: string; value: string; alert?: boolean }) {
  return (
    <div className={cn('rounded-xl border bg-card p-3', alert ? 'border-warning' : 'border-border')}>
      <div className="text-xs font-semibold text-muted">{label}</div>
      <div className={cn('mt-1 text-xl font-extrabold', alert ? 'text-warning' : 'text-foreground')}>{value}</div>
      <div className="mt-0.5 text-[11px] text-muted">{hint}</div>
    </div>
  );
}

/**
 * «الأدوات» — everything the shop buys that is not a part sold inside a repair: tools and consumables, each with the supplier it came
 * from (or «شراء من بره» for cash), its price and its date. Its figures are its own: nothing here counts in the stock value or the
 * shortage report.
 */
export function ToolsPage() {
  const [params, setParams] = useSearchParams();
  const filter = (FILTERS.find((f) => f.value === params.get('type'))?.value ?? 'all') as Filter;
  const page = Math.max(1, Number(params.get('page')) || 1);
  const q = params.get('q') ?? '';

  const patch = (changes: Record<string, string | null>, resetPage = true) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      for (const [k, v] of Object.entries(changes)) (v === null || v === '' ? n.delete(k) : n.set(k, v));
      if (resetPage) n.delete('page');
      return n;
    }, { replace: true });

  const [text, setText] = useState(q);
  const debounced = useDebounced(text, 150);
  useEffect(() => { if (debounced.trim() !== q) patch({ q: debounced.trim() || null }); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [debounced]);

  const [add, setAdd] = useState<{ open: boolean; route: 'cash' | 'supplier' }>({ open: false, route: 'cash' });
  const [buying, setBuying] = useState<ToolRow | null>(null);

  const list = useToolList({ q, type: filter, page, pageSize: PAGE_SIZE });
  const stats = useToolStats();
  const rows = list.data?.rows ?? [];
  const total = list.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold">الأدوات</h1>
          <p className="mt-0.5 text-xs text-muted">كل اللي بيشتري للمحل ومش بيتحاسب على العميل: أدوات ومواد استهلاكية.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => setAdd({ open: true, route: 'cash' })}><ShoppingCart size={18} />شراء من الدرج</Button>
          <Button onClick={() => setAdd({ open: true, route: 'supplier' })}><Plus size={18} />أداة أو مستلم جديد</Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Counter label="أصناف الأدوات" hint="عدة ومفكات وأجهزة فحص" value={String(stats.data?.toolsCount ?? 0)} />
        <Counter label="مواد استهلاكية" hint="لاصق، شرايط، كحول، قفازات" value={String(stats.data?.consumablesCount ?? 0)} />
        <Counter label="مشتريات الشهر" hint="من الموردين ومن بره" value={formatEgp(stats.data?.monthPurchases ?? 0)} />
        {/* One number he can act on: everything at or below the minimum. Items at zero are «خلص», the rest «قربت تخلص». */}
        <Counter label="محتاج تشتري" hint={(stats.data?.finished ?? 0) > 0 ? `منهم ${stats.data?.finished} خلصوا` : 'وصلت للحد الأدنى'} value={String(stats.data?.runningLow ?? 0)} alert={(stats.data?.runningLow ?? 0) > 0} />
      </div>

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b border-border p-3">
          <div className="relative min-w-56 flex-1">
            <Search size={18} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-primary" />
            <Input aria-label="بحث في الأدوات" className="h-11 search-field border-2 border-primary bg-search ps-10 font-medium text-search-text placeholder:text-search-text/70 focus:bg-card focus:outline-none"
              placeholder="ابحث باسم الأداة أو المادة…" value={text} onChange={(e) => setText(e.target.value)} />
          </div>
          <div role="group" aria-label="تصفية" className="flex flex-wrap gap-2">
            {FILTERS.map((f) => (
              <button key={f.value} type="button" aria-pressed={filter === f.value} onClick={() => patch({ type: f.value === 'all' ? null : f.value })}
                className={cn('rounded-full border px-3 py-1.5 text-sm font-bold', filter === f.value ? 'border-primary bg-primary text-white' : 'border-border bg-card hover:bg-primary-soft')}>{f.label}</button>
            ))}
          </div>
        </div>

        {list.isError ? (
          <ErrorState title="تعذّر تحميل الأدوات." error={list.error} onRetry={() => void list.refetch()} retrying={list.isFetching} />
        ) : list.isPending ? (
          <p className="p-10 text-center text-muted">جارٍ التحميل…</p>
        ) : rows.length === 0 ? (
          <div className="p-12 text-center">
            <p className="font-semibold">{filter === 'all' && !q ? 'مفيش أدوات مسجلة بعد' : 'لا توجد نتائج'}</p>
            <p className="mt-1 text-sm text-muted">{filter === 'all' && !q ? 'اضغط «أداة أو مستلم جديد» وسجّل أول واحدة' : 'غيّر البحث أو التصفية'}</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="border-b border-border bg-background/70">
                <tr>{['الاسم', 'النوع', 'الكمية', 'السعر', 'المورد', 'التاريخ', ''].map((h, i) => <th key={i} className="whitespace-nowrap px-3 py-2 text-start text-xs font-bold text-muted">{h}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((r) => (
                  <tr key={r.id} className="hover:bg-background/60">
                    <td className="px-3 py-2.5 font-semibold">{r.name}</td>
                    <td className="px-3 py-2.5"><span className={cn('rounded-md px-2 py-0.5 text-xs font-bold', KIND_STYLE[r.kind])}>{ITEM_KIND_LABEL[r.kind]}</span></td>
                    <td className="px-3 py-2.5">
                      <span className={cn('font-extrabold', r.quantity === 0 ? 'text-danger' : isLow(r) ? 'text-warning' : '')}>{r.quantity}</span>
                      {isLow(r) && <span className="ms-2 rounded bg-warning-soft px-1.5 py-0.5 text-[11px] font-bold text-warning">{r.quantity === 0 ? 'خلص' : 'قربت تخلص'}</span>}
                    </td>
                    <td className="px-3 py-2.5">{formatEgp(r.purchasePrice)}</td>
                    <td className="px-3 py-2.5">{r.lastSource === 'supplier' ? (r.lastSupplierName ?? 'مورد') : r.lastSource === 'cash' ? <span className="text-muted">شراء من بره</span> : <span className="text-muted">—</span>}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-xs text-muted">{r.lastPurchaseAt ? formatDate(r.lastPurchaseAt) : '—'}</td>
                    <td className="px-3 py-2.5 text-end">
                      <Button size="sm" variant="ghost" onClick={() => setBuying(r)} title="شراء كمية جديدة من الدرج"><ShoppingCart size={16} />شراء</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {total > 0 && (
          <div className="flex items-center justify-between border-t border-border px-4 py-2.5 text-sm text-muted">
            <span>{(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} من {total}</span>
            <div className="flex items-center gap-1">
              <Button size="icon" variant="ghost" aria-label="السابق" disabled={page <= 1} onClick={() => patch({ page: String(page - 1) }, false)}><ChevronRight size={18} /></Button>
              <span className="px-2">صفحة {page} / {pages}</span>
              <Button size="icon" variant="ghost" aria-label="التالي" disabled={page >= pages} onClick={() => patch({ page: String(page + 1) }, false)}><ChevronLeft size={18} /></Button>
            </div>
          </div>
        )}
        <p className="border-t border-border px-4 py-2 text-center text-[11px] text-muted">الأدوات والمستلزمات مش بتدخل في قيمة المخزون ولا في تقرير النواقص، حسابها لوحدها هنا.</p>
      </Card>

      <AddToolDialog open={add.open} route={add.route} onOpenChange={(o) => setAdd((a) => ({ ...a, open: o }))} />
      <BuyToolDialog tool={buying} onClose={() => setBuying(null)} />
    </div>
  );
}
