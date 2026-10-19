import type { CustomerRow } from '@shared/types/parties';
import { ChevronLeft, ChevronRight, MessageCircle, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { formatEgp } from '@/lib/money';
import { reminderMessage, sendWhatsApp, waNumber } from '@/lib/whatsapp';
import { useDebounced } from '@/modules/devices/hooks/useDebounced';
import { useSettings } from '@/modules/settings/hooks/useSettings';
import { CustomerDetailsDialog } from '../components/CustomerDetailsDialog';
import { CustomerFormDialog } from '../components/CustomerFormDialog';
import { DeleteCustomerDialog } from '../components/DeleteCustomerDialog';
import { useCustomerList, useCustomerSummary } from '../hooks/useCustomers';

const PAGE_SIZE = 25;
/** A customer with this many repairs or more gets the «عميل متكرر» badge. */
const REGULAR_AT = 2;
const th = 'whitespace-nowrap px-3 py-2.5 text-start text-xs font-bold text-muted';
const td = 'px-3 py-3 align-middle';

/** Filters live in the URL (?q=&owing=1&page=). */
export function CustomersPage() {
  const [params, setParams] = useSearchParams();
  const owing = params.get('owing') === '1';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const q = params.get('q') ?? '';

  const [form, setForm] = useState<CustomerRow | null | undefined>(undefined);   // undefined = closed, null = new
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
  const debounced = useDebounced(text, 300);
  useEffect(() => { if (debounced.trim() !== q) patch({ q: debounced.trim() || null }); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [debounced]);

  const settings = useSettings();
  const remind = (c: CustomerRow) => {
    const text = reminderMessage({ name: c.name, remaining: c.remaining, repairsCount: c.repairsCount, shopName: settings.data?.shopName ?? '', shopPhone: settings.data?.shopPhone ?? '' });
    sendWhatsApp(c.phone, text)
      .then((route) => toast.success(route === 'app' ? 'فُتحت المحادثة في تطبيق واتساب — راجع الرسالة واضغط إرسال' : 'فُتحت المحادثة في واتساب ويب — راجع الرسالة واضغط إرسال'))
      .catch((e: Error) => toast.error(`تعذّر فتح واتساب: ${e.message}`));
  };

  const summary = useCustomerSummary();
  const list = useCustomerList({ ...(q ? { q } : {}), ...(owing ? { owing: true } : {}), page, pageSize: PAGE_SIZE });
  const rows = list.data?.rows ?? [];
  const total = list.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const filtered = !!(q || owing);
  const s = summary.data;
  const card = 'flex flex-col gap-1 rounded-xl border bg-card px-4 py-3 text-start shadow-[0_1px_2px_rgba(16,24,40,0.04)]';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-extrabold">العملاء</h1>
        <Button onClick={() => setForm(null)}><Plus size={18} />عميل جديد</Button>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <button type="button" aria-pressed={!filtered} onClick={() => { setText(''); setParams({}, { replace: true }); }} className={cn(card, !filtered ? 'border-primary ring-1 ring-primary' : 'border-border hover:border-primary/60')}>
          <span className="text-xs text-muted">عدد العملاء</span><span className="text-2xl font-extrabold">{s ? s.count : '—'}</span>
        </button>
        <button type="button" aria-pressed={owing} onClick={() => patch({ owing: owing ? null : '1' })} className={cn(card, owing ? 'border-warning ring-1 ring-warning' : 'border-border hover:border-warning/60')}>
          <span className="text-xs text-muted">عملاء عليهم مبالغ</span><span className="text-2xl font-extrabold text-warning">{s ? s.owingCount : '—'}</span>
        </button>
        <button type="button" aria-pressed={owing} onClick={() => patch({ owing: owing ? null : '1' })} className={cn(card, owing ? 'border-warning ring-1 ring-warning' : 'border-border hover:border-warning/60')}>
          <span className="text-xs text-muted">إجمالي المتبقي عند العملاء</span><span className="text-xl font-extrabold">{s ? formatEgp(s.totalRemaining) : '—'}</span>
        </button>
      </div>

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b border-border p-3">
          <div className="relative min-w-64 flex-1">
            <Search size={16} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-muted" />
            <Input aria-label="بحث في العملاء" className="ps-9" placeholder="بحث بالاسم أو رقم الهاتف" value={text} onChange={(e) => setText(e.target.value)} />
          </div>
          {filtered && <Button variant="ghost" onClick={() => { setText(''); setParams({}, { replace: true }); }}>مسح الفلاتر</Button>}
        </div>

        {list.isError ? <p role="alert" className="p-10 text-center text-danger">تعذّر تحميل العملاء: {list.error.message}</p>
          : list.isPending ? <p className="p-10 text-center text-muted">جارٍ التحميل…</p>
          : rows.length === 0 ? (
            <div className="p-12 text-center">
              <p className="font-semibold">{filtered ? 'لا يوجد عملاء مطابقون' : 'لا يوجد عملاء بعد'}</p>
              <p className="mt-1 text-sm text-muted">{filtered ? 'جرّب تغيير البحث أو مسح الفلاتر' : 'العملاء يُضافون تلقائياً مع أول عملية صيانة، أو اضغط «عميل جديد»'}</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-sm">
                <thead className="border-b border-border bg-background/70">
                  <tr><th scope="col" className={th}>العميل</th><th scope="col" className={th}>العمليات</th><th scope="col" className={th}>الإجمالي</th><th scope="col" className={th}>المدفوع</th><th scope="col" className={th}>المتبقي</th><th scope="col" className={th}>إجراءات</th></tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.map((c) => (
                    <tr key={c.id} onClick={() => setDetails(c)} className="cursor-pointer hover:bg-primary-soft/40">
                      <td className={td}>
                        <div className="flex flex-col items-start gap-1">
                          <button type="button" onClick={(e) => { e.stopPropagation(); setDetails(c); }} className="text-base font-bold text-foreground hover:text-primary hover:underline" aria-label={`فتح ملف ${c.name}`}>{c.name}</button>
                          <span className="ltr text-sm text-muted">{c.phone ?? 'بدون رقم'}</span>
                          {(c.repairsCount >= REGULAR_AT || c.remaining > 0) && (
                            <div className="flex flex-wrap gap-1.5">
                              {c.repairsCount >= REGULAR_AT && <Badge className="bg-info-soft text-info">عميل متكرر · {c.repairsCount} عمليات</Badge>}
                              {c.remaining > 0 && <Badge className="bg-warning-soft text-warning">عليه {formatEgp(c.remaining)}</Badge>}
                            </div>
                          )}
                        </div>
                      </td>
                      <td className={td}>{c.repairsCount}</td>
                      <td className={`${td} font-semibold`}>{formatEgp(c.totalBilled)}</td>
                      <td className={`${td} text-success`}>{formatEgp(c.totalPaid)}</td>
                      <td className={`${td} font-bold ${c.remaining > 0 ? 'text-warning' : 'text-muted'}`}>{formatEgp(c.remaining)}</td>
                      <td className={td}>
                        <div className="flex gap-0.5" onClick={(e) => e.stopPropagation()}>
                          {c.remaining > 0 && waNumber(c.phone) !== null && (
                            <Button size="icon" variant="ghost" title="تذكير بالمتبقي عبر واتساب" aria-label={`تذكير ${c.name} بالمتبقي عبر واتساب`} className="text-success" onClick={() => remind(c)}><MessageCircle size={16} /></Button>
                          )}
                          <Button size="icon" variant="ghost" title="تعديل" aria-label={`تعديل ${c.name}`} onClick={() => setForm(c)}><Pencil size={16} /></Button>
                          <Button size="icon" variant="ghost" title="حذف" aria-label={`حذف ${c.name}`} className="text-danger" onClick={() => setDeleting(c)}><Trash2 size={16} /></Button>
                        </div>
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
              <Button size="icon" variant="ghost" aria-label="الصفحة السابقة" disabled={page <= 1} onClick={() => patch({ page: String(page - 1) }, false)}><ChevronRight size={18} /></Button>
              <span className="px-2">صفحة {page} / {pages}</span>
              <Button size="icon" variant="ghost" aria-label="الصفحة التالية" disabled={page >= pages} onClick={() => patch({ page: String(page + 1) }, false)}><ChevronLeft size={18} /></Button>
            </div>
          </div>
        )}
      </Card>

      <CustomerFormDialog open={form !== undefined} onOpenChange={(o) => !o && setForm(undefined)} customer={form ?? null} />
      <CustomerDetailsDialog customer={details} onClose={() => setDetails(null)} onEdit={(c) => { setDetails(null); setForm(c); }} />
      <DeleteCustomerDialog customer={deleting} onClose={() => setDeleting(null)} />
    </div>
  );
}
