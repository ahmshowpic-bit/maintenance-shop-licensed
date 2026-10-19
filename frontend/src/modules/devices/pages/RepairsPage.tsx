import { REPAIR_STATUSES } from '@shared/types/enums';
import { ChevronLeft, ChevronRight, LayoutGrid, Plus, Search, Table2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input, Select } from '@/components/ui/input';
import { REPAIR_STATUS_LABEL } from '@/lib/labels';
import { NewRepairDialog } from '../components/NewRepairDialog';
import { RepairDetailsDialog } from '../components/RepairDetailsDialog';
import { RepairsBoard } from '../components/RepairsBoard';
import { RepairsTable } from '../components/RepairsTable';
import { SummaryCards } from '../components/SummaryCards';
import { useDebounced } from '../hooks/useDebounced';
import { useRepairList } from '../hooks/useRepairs';

const PAGE_SIZE = 25;

/** Filters and the open repair live in the URL (?q=&status=&owing=1&page=&open=), so Back works and a state can be bookmarked. */
export function RepairsPage() {
  const [params, setParams] = useSearchParams();
  const status = REPAIR_STATUSES.find((s) => s === params.get('status'));
  const owing = params.get('owing') === '1';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const q = params.get('q') ?? '';
  const view = params.get('view') === 'table' ? 'table' : 'cards';   // cards (one column per stage) is the default
  const open = Number(params.get('open')) || null;
  const [creating, setCreating] = useState(false);

  const patch = (changes: Record<string, string | null>, resetPage = true) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      for (const [k, v] of Object.entries(changes)) (v === null || v === '' ? n.delete(k) : n.set(k, v));
      if (resetPage) n.delete('page');
      return n;
    }, { replace: true });

  // typing is local; the URL (and the request) follow 300 ms after the last keystroke
  const [text, setText] = useState(q);
  const debounced = useDebounced(text, 300);
  useEffect(() => { if (debounced.trim() !== q) patch({ q: debounced.trim() || null }); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [debounced]);

  const list = useRepairList({ ...(status ? { status } : {}), ...(owing ? { owing: true } : {}), ...(q ? { q } : {}), page, pageSize: PAGE_SIZE });
  const rows = list.data?.rows ?? [];
  const total = list.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const filtered = !!(status || owing || q);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-extrabold">الصيانة</h1>
        <div className="flex items-center gap-2">
          <div role="group" aria-label="طريقة العرض" className="flex overflow-hidden rounded-lg border border-border bg-card">
            {([['cards', 'بطاقات', LayoutGrid], ['table', 'جدول', Table2]] as const).map(([v, label, Icon]) => (
              <button key={v} type="button" aria-pressed={view === v} onClick={() => patch({ view: v === 'cards' ? null : v }, false)}
                className={`flex items-center gap-1.5 px-3 py-2 text-sm font-semibold ${view === v ? 'bg-primary-soft text-primary' : 'text-muted hover:bg-background'}`}><Icon size={15} />{label}</button>
            ))}
          </div>
          <Button onClick={() => setCreating(true)}><Plus size={18} />عملية صيانة جديدة</Button>
        </div>
      </div>

      <SummaryCards status={status} owing={owing} onStatus={(s) => patch({ status: s ?? null })} onOwing={(v) => patch({ owing: v ? '1' : null })} />

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b border-border p-3">
          <div className="relative min-w-64 flex-1">
            <Search size={16} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-muted" />
            <Input aria-label="بحث في العمليات" className="ps-9" placeholder="بحث: اسم العميل، الهاتف، كود الجهاز، الموديل، العطل" value={text} onChange={(e) => setText(e.target.value)} />
          </div>
          <Select aria-label="تصفية بالحالة" className="w-44" value={status ?? ''} onChange={(e) => patch({ status: e.target.value || null })}>
            <option value="">كل الحالات</option>
            {REPAIR_STATUSES.map((s) => <option key={s} value={s}>{REPAIR_STATUS_LABEL[s]}</option>)}
          </Select>
          {filtered && <Button variant="ghost" onClick={() => { setText(''); setParams(view === 'table' ? { view: 'table' } : {}, { replace: true }); }}>مسح الفلاتر</Button>}
        </div>

        {view === 'table' && (list.isError ? (
          <p role="alert" className="p-10 text-center text-danger">تعذّر تحميل العمليات: {list.error.message}</p>
        ) : list.isPending ? (
          <p className="p-10 text-center text-muted">جارٍ التحميل…</p>
        ) : rows.length === 0 ? (
          <div className="p-12 text-center">
            <p className="font-semibold">{filtered ? 'لا توجد عمليات مطابقة' : 'لا توجد عمليات صيانة بعد'}</p>
            <p className="mt-1 text-sm text-muted">{filtered ? 'جرّب تغيير البحث أو مسح الفلاتر' : 'اضغط «عملية صيانة جديدة» لتسجيل أول جهاز'}</p>
          </div>
        ) : <RepairsTable rows={rows} onOpen={(id) => patch({ open: String(id) }, false)} />)}

        {view === 'table' && total > 0 && (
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

      {view === 'cards' && <RepairsBoard status={status} owing={owing} q={q} onOpen={(id) => patch({ open: String(id) }, false)} onShowTable={(s) => patch({ view: 'table', status: s }, true)} />}

      <NewRepairDialog open={creating} onOpenChange={setCreating} onCreated={(id) => patch({ open: String(id) }, false)} />
      <RepairDetailsDialog repairId={open} onClose={() => patch({ open: null }, false)} />
    </div>
  );
}
