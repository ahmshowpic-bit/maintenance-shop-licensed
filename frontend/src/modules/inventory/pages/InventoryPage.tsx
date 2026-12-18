import type { InventoryItem } from '@shared/types/inventory';
import { ChevronLeft, ChevronRight, MessageCircle, Plus, Search, Tags } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/Kbd';
import { Card } from '@/components/ui/card';
import { useQuickActions } from '@/layouts/QuickActions';
import { Input, Select } from '@/components/ui/input';
import { useDebounced } from '@/modules/devices/hooks/useDebounced';
import { CategoriesDialog } from '../components/CategoriesDialog';
import { DeleteItemDialog } from '../components/DeleteItemDialog';
import { ItemFormDialog } from '../components/ItemFormDialog';
import { ItemsTable } from '../components/ItemsTable';
import { SendShortagesDialog } from '../components/SendShortagesDialog';
import { MovementsDialog } from '../components/MovementsDialog';
import { StockActionDialog, type StockMode } from '../components/StockActionDialog';
import { StockSummary } from '../components/StockSummary';
import { useCategories, useItemList } from '../hooks/useInventory';
import { ErrorState } from '@/components/ErrorState';

const PAGE_SIZE = 25;
const STATUSES = ['out', 'low', 'ok'] as const;

/** Filters live in the URL (?q=&category=&status=&page=) like the repairs page. */
export function InventoryPage() {
  const [params, setParams] = useSearchParams();
  const status = STATUSES.find((s) => s === params.get('status'));
  const categoryId = Number(params.get('category')) || undefined;
  const page = Math.max(1, Number(params.get('page')) || 1);
  const q = params.get('q') ?? '';

  const { openNewItem } = useQuickActions();      // «صنف جديد» (F4) is opened by the app-wide dialog, from any page
  const [formItem, setFormItem] = useState<InventoryItem | undefined>(undefined);   // the item being edited (undefined = closed)
  const [stock, setStock] = useState<{ mode: StockMode; item: InventoryItem } | null>(null);
  const [history, setHistory] = useState<InventoryItem | null>(null);
  const [deleting, setDeleting] = useState<InventoryItem | null>(null);
  const [catsOpen, setCatsOpen] = useState(false);
  const [shortagesOpen, setShortagesOpen] = useState(false);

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

  const cats = useCategories();
  const list = useItemList({ ...(q ? { q } : {}), ...(categoryId ? { categoryId } : {}), ...(status ? { status } : {}), page, pageSize: PAGE_SIZE });
  const rows = list.data?.rows ?? [];
  const total = list.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const filtered = !!(q || categoryId || status);
  const searching = text.trim().length > 0;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-extrabold">المخزون</h1>
        {!searching && <div className="flex gap-2">
          <Button variant="outline" onClick={() => setShortagesOpen(true)}><MessageCircle size={18} />تقرير النواقص</Button>
          <Button variant="outline" onClick={() => setCatsOpen(true)}><Tags size={18} />التصنيفات</Button>
          <Button title="صنف جديد (F4)" onClick={openNewItem}><Plus size={18} />صنف جديد<Kbd>F4</Kbd></Button>
        </div>}
      </div>

      {!searching && <StockSummary status={status} onStatus={(s) => patch({ status: s ?? null })} />}

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b border-border p-3">
          <div className="relative min-w-64 flex-1">
            <Search size={18} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-primary" />
            <Input aria-label="بحث في المخزون" className="h-11 search-field border-2 border-primary bg-search ps-10 font-medium text-search-text placeholder:text-search-text/70 focus:bg-card focus:outline-none" placeholder="بحث: اسم الصنف، الشركة، الكود، الموديل المتوافق" value={text} onChange={(e) => setText(e.target.value)} />
          </div>
          {!searching && <><Select aria-label="تصفية بالتصنيف" className="w-44" value={categoryId ?? ''} onChange={(e) => patch({ category: e.target.value || null })}>
            <option value="">كل التصنيفات</option>
            {(cats.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
          <Select aria-label="تصفية بحالة المخزون" className="w-40" value={status ?? ''} onChange={(e) => patch({ status: e.target.value || null })}>
            <option value="">كل الحالات</option><option value="ok">متوفر</option><option value="low">منخفض</option><option value="out">نافد</option>
          </Select></>}
          {filtered && <Button variant="ghost" onClick={() => { setText(''); setParams({}, { replace: true }); }}>مسح الفلاتر</Button>}
        </div>

        {list.isError ? (
          <ErrorState title="تعذّر تحميل المخزون." error={list.error} onRetry={() => void list.refetch()} retrying={list.isFetching} />
        ) : list.isPending ? (
          <p className="p-10 text-center text-muted">جارٍ التحميل…</p>
        ) : rows.length === 0 ? (
          <div className="p-12 text-center">
            <p className="font-semibold">{filtered ? 'لا توجد أصناف مطابقة' : 'المخزون فارغ'}</p>
            <p className="mt-1 text-sm text-muted">{filtered ? 'غيّر البحث أو امسح عوامل التصفية' : 'اضغط «صنف جديد» لإضافة أول صنف'}</p>
          </div>
        ) : (
          <ItemsTable rows={rows} actions={{
            onEdit: (it) => setFormItem(it), onBuy: (it) => setStock({ mode: 'purchase', item: it }), onAdjust: (it) => setStock({ mode: 'adjust', item: it }),
            onHistory: setHistory, onDelete: setDeleting,
          }} />
        )}

        {total > 0 && (
          <div className="flex items-center justify-between border-t border-border px-4 py-2.5 text-sm text-muted">
            <span>{(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} من {total}</span>
            <div className="flex items-center gap-1">
              <Button size="icon" variant="ghost" aria-label="الصفحة السابقة" disabled={page <= 1} onClick={() => patch({ page: String(page - 1) }, false)}><ChevronRight size={18} /></Button>
              <span className="px-2">صفحة {page} / {pages}</span>
              <Button size="icon" variant="ghost" aria-label="الصفحة التالية" disabled={page >= pages} onClick={() => patch({ page: String(page + 1) }, false)}><ChevronLeft size={18} /></Button>
            </div>
          </div>
        )}
      </Card>

      <ItemFormDialog open={formItem !== undefined} onOpenChange={(o) => !o && setFormItem(undefined)} item={formItem ?? null} />
      <StockActionDialog mode={stock?.mode ?? null} item={stock?.item ?? null} onClose={() => setStock(null)} />
      <MovementsDialog item={history} onClose={() => setHistory(null)} />
      <DeleteItemDialog item={deleting} onClose={() => setDeleting(null)} />
      <SendShortagesDialog open={shortagesOpen} onOpenChange={setShortagesOpen} />
      <CategoriesDialog open={catsOpen} onOpenChange={setCatsOpen} />
    </div>
  );
}
