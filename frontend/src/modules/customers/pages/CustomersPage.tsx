import { PIN_LIMIT, type CustomerRow } from '@shared/types/parties';
import { ChevronLeft, ChevronRight, Pin, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { customersApi } from '@/api/customers';
import { Kbd } from '@/components/Kbd';
import { Button } from '@/components/ui/button';
import { useQuickActions } from '@/layouts/QuickActions';
import { Card } from '@/components/ui/card';
import { SearchInput } from '@/components/SearchInput';
import { cn } from '@/lib/cn';
import { formatEgp } from '@/lib/money';
import { useDebounced } from '@/modules/devices/hooks/useDebounced';
import { CustomerCard } from '../components/CustomerCard';
import { CustomerDetailsDialog } from '../components/CustomerDetailsDialog';
import { CustomerFormDialog } from '../components/CustomerFormDialog';
import { DeleteCustomerDialog } from '../components/DeleteCustomerDialog';
import { useCustomerList, useCustomerSummary, useCustomerWrite } from '../hooks/useCustomers';
import { ErrorState } from '@/components/ErrorState';

const PAGE_SIZE = 24;      // divides evenly into 2 and 3 columns

/** Filters live in the URL (?q=&owing=1&page=). */
export function CustomersPage() {
  const [params, setParams] = useSearchParams();
  const owing = params.get('owing') === '1';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const q = params.get('q') ?? '';

  const { openNewCustomer, openNewFor } = useQuickActions();      // «عميل جديد» (F5) is opened by the app-wide dialog, from any page
  const [form, setForm] = useState<CustomerRow | undefined>(undefined);   // the customer being edited (undefined = closed)
  const [details, setDetails] = useState<CustomerRow | null>(null);
  const [deleting, setDeleting] = useState<CustomerRow | null>(null);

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

  const pinMut = useCustomerWrite((v: { id: number; pinned: boolean }) => customersApi.pin(v.id, v.pinned), (r) => toast.success(r.pinnedAt ? `تم تثبيت ${r.name}` : `تم إلغاء تثبيت ${r.name}`));
  const summary = useCustomerSummary();
  const list = useCustomerList({ ...(q ? { q } : {}), ...(owing ? { owing: true } : {}), page, pageSize: PAGE_SIZE });
  const rows = list.data?.rows ?? [];
  const total = list.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const filtered = !!(q || owing);
  const searching = text.trim().length > 0;
  const s = summary.data;
  // pinned customers get their own row at the top of the unfiltered first page; a search or filter shows just its matches (pinned ones still first)
  const pinnedRows = rows.filter((c) => c.pinnedAt);
  const sections = !filtered && page === 1 && pinnedRows.length > 0
    ? [{ title: `المثبّتون (${pinnedRows.length}/${PIN_LIMIT})`, pinned: true, rows: pinnedRows }, { title: 'باقي العملاء', pinned: false, rows: rows.filter((c) => !c.pinnedAt) }]
    : [{ title: '', pinned: false, rows }];
  const card = 'flex flex-col gap-1 rounded-xl border bg-card px-4 py-3 text-start shadow-[0_1px_2px_rgba(16,24,40,0.04)]';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-extrabold">العملاء</h1>
        {!searching && <Button title="عميل جديد (F5)" onClick={openNewCustomer}><Plus size={18} />عميل جديد<Kbd>F5</Kbd></Button>}
      </div>

      {!searching && <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <button type="button" aria-pressed={!filtered} onClick={() => { setText(''); setParams({}, { replace: true }); }} className={cn(card, !filtered ? 'border-primary ring-1 ring-primary' : 'border-border hover:border-primary/60')}>
          <span className="text-xs text-muted">عدد العملاء</span><span className="text-2xl font-extrabold">{s ? s.count : '—'}</span>
        </button>
        <button type="button" aria-pressed={owing} onClick={() => patch({ owing: owing ? null : '1' })} className={cn(card, owing ? 'border-warning ring-1 ring-warning' : 'border-border hover:border-warning/60')}>
          <span className="text-xs text-muted">عملاء عليهم مبالغ</span><span className="text-2xl font-extrabold text-warning">{s ? s.owingCount : '—'}</span>
        </button>
        <button type="button" aria-pressed={owing} onClick={() => patch({ owing: owing ? null : '1' })} className={cn(card, owing ? 'border-warning ring-1 ring-warning' : 'border-border hover:border-warning/60')}>
          <span className="text-xs text-muted">إجمالي المتبقي عند العملاء</span><span className="text-xl font-extrabold">{s ? formatEgp(s.totalRemaining) : '—'}</span>
        </button>
      </div>}

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b border-border p-3">
          <SearchInput aria-label="بحث في العملاء" placeholder="بحث بالاسم أو رقم الهاتف" value={text} onChange={(e) => setText(e.target.value)} />
          {filtered && <Button variant="ghost" onClick={() => { setText(''); setParams({}, { replace: true }); }}>مسح الفلاتر</Button>}
        </div>

        {list.isError ? <ErrorState title="تعذّر تحميل العملاء." error={list.error} onRetry={() => void list.refetch()} retrying={list.isFetching} />
          : list.isPending ? <p className="p-10 text-center text-muted">جارٍ التحميل…</p>
          : rows.length === 0 ? (
            <div className="p-12 text-center">
              <p className="font-semibold">{filtered ? 'لا يوجد عملاء مطابقون' : 'لا يوجد عملاء بعد'}</p>
              <p className="mt-1 text-sm text-muted">{filtered ? 'غيّر البحث أو امسح عوامل التصفية' : 'العملاء يُضافون تلقائياً مع أول عملية صيانة، أو اضغط «عميل جديد»'}</p>
            </div>
          ) : (
            <div className="space-y-4 bg-background/60 p-5">
              {sections.map((sec) => (
                <section key={sec.title} aria-label={sec.title || 'العملاء'} className="space-y-3">
                  {sec.title && <h2 className="flex items-center gap-1.5 text-sm font-bold text-muted">{sec.pinned && <Pin size={14} aria-hidden="true" />}{sec.title}</h2>}
                  <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
                    {sec.rows.map((c) => <CustomerCard key={c.id} c={c} onOpen={() => setDetails(c)} onEdit={() => setForm(c)} onDelete={() => setDeleting(c)} onPin={() => pinMut.mutate({ id: c.id, pinned: !c.pinnedAt })} onNewDevice={() => openNewFor(c)} />)}
                  </div>
                </section>
              ))}
            </div>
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

      <CustomerFormDialog open={form !== undefined} onOpenChange={(o) => !o && setForm(undefined)} customer={form ?? null} />
      <CustomerDetailsDialog customer={details} onClose={() => setDetails(null)} onEdit={(c) => { setDetails(null); setForm(c); }} onNewDevice={(c) => { setDetails(null); openNewFor(c); }} />
      <DeleteCustomerDialog customer={deleting} onClose={() => setDeleting(null)} />
    </div>
  );
}
