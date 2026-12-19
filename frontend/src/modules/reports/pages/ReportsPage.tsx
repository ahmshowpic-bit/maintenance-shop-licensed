import { itemLabel } from '@/lib/itemName';
import { PERIOD_LABEL, type PeriodKind, PERIOD_KINDS } from '@shared/types/reports';
import { Download, FileText, MessageCircle, Printer } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { AppLink as Link } from '@/components/AppLink';
import { useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { formatEgp } from '@/lib/money';
import { ChoiceChips } from '@/modules/inventory/components/ChoiceChips';
import { useSettings } from '@/modules/settings/hooks/useSettings';
import { DailyChart } from '../components/DailyChart';
import { ForecastView } from '../components/ForecastView';
import { SendReportDialog } from '../components/SendReportDialog';
import { useReport } from '../hooks/useReport';
import { buildReportCsv, downloadCsv } from '../lib/reportCsv';
import { saveReportPdf } from '../lib/reportPdf';
import { ErrorState } from '@/components/ErrorState';
import { userErrorText } from '@/lib/userError';
import { FeatureLocked, LockedFeature } from '@/modules/license/components/FeatureLocked';
import { useFeature } from '@/modules/license/hooks/useLicense';

const isDay = (s: string | null): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const th = 'whitespace-nowrap px-3 py-2 text-start text-xs font-bold text-muted';

function Stat({ title, value, hint, tone }: { title: string; value: string; hint: string; tone?: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-border bg-card px-4 py-3 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
      <span className="text-xs font-semibold text-muted">{title}</span><span className={cn('text-xl font-extrabold', tone)}>{value}</span>
      <span className="text-[11px] leading-snug text-muted/80">{hint}</span>
    </div>
  );
}
function Panel({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return <Card className={cn('overflow-hidden break-inside-avoid', className)}><h2 className="border-b border-border px-4 py-3 font-bold">{title}</h2>{children}</Card>;
}
const Empty = ({ text }: { text: string }) => <p className="p-6 text-center text-sm text-muted">{text}</p>;

type View = 'report' | 'forecast';
function ViewSwitch({ view, onChange }: { view: View; onChange: (v: View) => void }) {
  return <ChoiceChips label="العرض" value={view} onChange={(v) => v && onChange(v)} options={[{ value: 'report', label: 'تقرير الفترة' }, { value: 'forecast', label: 'التوقعات ومقارنة الشهور' }]} />;
}

/** Period in the URL (?period=month|today|… &from=&to= for custom). Everything below is for THAT period, except stock / debts which are "now". */
export function ReportsPage() {
  const [params, setParams] = useSearchParams();
  // Ctrl+P = print, on this page only, and not while a window is open on top of it (the physical key, so it also works on an Arabic layout).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'KeyP' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      e.preventDefault();
      if (e.repeat || document.querySelector('[role="dialog"]')) return;
      window.print();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const raw = params.get('period');
  const period = (PERIOD_KINDS as readonly string[]).includes(raw ?? '') ? (raw as PeriodKind) : 'month';
  const from = isDay(params.get('from')) ? params.get('from') : null;
  const to = isDay(params.get('to')) ? params.get('to') : null;
  const set = (changes: Record<string, string | null>) => setParams((p) => { const n = new URLSearchParams(p); for (const [k, v] of Object.entries(changes)) (v ? n.set(k, v) : n.delete(k)); return n; }, { replace: true });

  const reportsAllowed = useFeature('reports');
  const shortagesAllowed = useFeature('shortages');
  const exportAllowed = useFeature('export');
  const whatsappAllowed = useFeature('whatsapp');
  const q = useReport(period, from, to);
  const s = q.data;
  const customIncomplete = period === 'custom' && (!from || !to || to < from);
  const settings = useSettings();
  const shop = { name: settings.data?.shopName ?? '', phone: settings.data?.shopPhone ?? '', address: settings.data?.shopAddress ?? '' };
  const [sending, setSending] = useState(false);
  const [exporting, setExporting] = useState(false);
  const exportPdf = async () => {
    if (!s || exporting) return;
    setExporting(true);
    try {
      const saved = await saveReportPdf(s, shop);
      if (saved) toast.success(`تم حفظ التقرير: ${saved}`, { duration: 8000 });
    } catch (e) { toast.error(userErrorText(e, 'تعذّر إنشاء ملف PDF')); }
    finally { setExporting(false); }
  };

  if (reportsAllowed === false) {
    return (
      <div className="space-y-5">
        <h1 className="text-2xl font-extrabold">التقارير</h1>
        <LockedFeature feature="reports">
          <div className="space-y-5" aria-hidden="true">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
              {['عمليات مستلمة', 'عمليات مسلّمة', 'قيمة الفواتير', 'الربح المتوقع من الفواتير', 'المحصّل فعليًا', 'الربح الداخل في الأرباح'].map((title) => (
                <div key={title} className="flex flex-col gap-1 rounded-xl border border-border bg-card px-4 py-3">
                  <span className="text-xs font-semibold text-muted">{title}</span>
                  <span className="text-xl font-extrabold">—</span>
                </div>
              ))}
            </div>
            <Card className="p-4">
              <div className="space-y-3">
                {[0, 1, 2, 3].map((i) => <div key={i} className="h-4 rounded bg-background" style={{ width: `${88 - i * 14}%` }} />)}
              </div>
            </Card>
          </div>
        </LockedFeature>
      </div>
    );
  }
  const view: View = params.get('view') === 'forecast' ? 'forecast' : 'report';
  const setView = (v: View) => set({ view: v === 'forecast' ? 'forecast' : null });
  if (view === 'forecast') {
    return (
      <div className="space-y-5">
        <h1 className="text-2xl font-extrabold">التقارير</h1>
        <ViewSwitch view={view} onChange={setView} />
        <ForecastView />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-extrabold">التقارير</h1>
        <div className="flex gap-2 print:hidden">
          <Button disabled={!s || exporting || exportAllowed === false} title={exportAllowed === false ? 'ميزة التصدير غير مشمولة في ترخيصك الحالي' : undefined} onClick={() => void exportPdf()}><FileText size={16} />{exporting ? 'جارٍ التجهيز…' : 'تصدير PDF'}</Button>
          <Button variant="outline" disabled={!s || whatsappAllowed === false || exportAllowed === false} title={whatsappAllowed === false ? 'ميزة واتساب غير مشمولة في ترخيصك الحالي' : exportAllowed === false ? 'ميزة التصدير غير مشمولة في ترخيصك الحالي' : undefined} onClick={() => setSending(true)}><MessageCircle size={16} />إرسال واتساب</Button>
          <Button variant="outline" disabled={!s || exportAllowed === false} title={exportAllowed === false ? 'ميزة التصدير غير مشمولة في ترخيصك الحالي' : undefined} onClick={() => s && downloadCsv(`تقرير-${PERIOD_LABEL[s.period.kind]}.csv`, buildReportCsv(s))}><Download size={16} />تصدير Excel</Button>
          <Button variant="outline" onClick={() => window.print()}><Printer size={16} />طباعة</Button>
        </div>
      </div>

      <div className="print:hidden"><ViewSwitch view={view} onChange={setView} /></div>

      <Card className="space-y-3 p-4 print:hidden">
        <ChoiceChips label="الفترة" value={period} onChange={(v) => v && set({ period: v === 'month' ? null : v })} options={PERIOD_KINDS.map((k) => ({ value: k, label: PERIOD_LABEL[k] }))} />
        {period === 'custom' && (
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-xs text-muted">من تاريخ<Input type="date" aria-label="من تاريخ" className="mt-1 w-44" value={from ?? ''} onChange={(e) => set({ from: e.target.value || null })} /></label>
            <label className="text-xs text-muted">إلى تاريخ<Input type="date" aria-label="إلى تاريخ" className="mt-1 w-44" value={to ?? ''} onChange={(e) => set({ to: e.target.value || null })} /></label>
            {customIncomplete && <span className="text-sm text-warning">اختر تاريخ بداية ونهاية صحيحين</span>}
          </div>
        )}
      </Card>

      {q.isError ? <ErrorState title="تعذّر تحميل التقرير." error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />
        : !s ? <p className="p-10 text-center text-muted">{customIncomplete ? 'اختر الفترة لعرض التقرير' : 'جارٍ التحميل…'}</p>
        : (
          <>
            <p className="hidden text-sm text-muted print:block">{PERIOD_LABEL[s.period.kind]}</p>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
              <Stat title="عمليات مستلمة" value={String(s.repairs.received)} hint="فُتحت في هذه الفترة" />
              <Stat title="عمليات مسلّمة" value={String(s.repairs.delivered)} hint="سُلّمت إلى العملاء في هذه الفترة" />
              <Stat title="قيمة الفواتير" value={formatEgp(s.repairs.sales)} hint="إجمالي فواتير العمليات المستلمة في الفترة" />
              <Stat title="الربح المتوقع من الفواتير" value={formatEgp(s.repairs.operationProfit)} hint="الفاتورة ناقص تكلفة القطع، حتى لو لم تُحصّل بعد" tone="text-success" />
              <Stat title="المحصّل فعليًا" value={formatEgp(s.repairs.collected)} hint="كل المبالغ التي دخلت في الفترة، حتى من عمليات قديمة" />
              <Stat title="الربح الداخل في الأرباح" value={formatEgp(s.treasury.profit.earned)} hint="ما زاد عن تكلفة القطع من المبالغ المحصّلة فعليًا" tone="text-success" />
            </div>
            <details className="rounded-xl border border-border bg-card px-4 py-3 text-sm print:hidden">
              <summary className="cursor-pointer font-bold text-primary">لماذا يختلف «الربح المتوقع» عن «الربح الداخل في الأرباح»؟</summary>
              <div className="mt-2 space-y-2 leading-relaxed text-muted">
                <p><b className="text-foreground">الربح المتوقع</b> يُحسب على الفاتورة كلها عند فتح العملية: سعر الفاتورة ناقص تكلفة القطع.</p>
                <p><b className="text-foreground">الربح الداخل في الأرباح</b> يدخل فقط عندما يدفع العميل. أول مبلغ يُدفع يغطي ثمن القطعة، وبعده كل جنيه ربح.</p>
                <p>مثال: فاتورة 500 والقطعة بـ 200. الربح المتوقع 300. إذا دفع العميل 150 فقط فالربح الداخل صفر، وإذا دفع 350 فالربح 150، وإذا دفع الـ 500 كاملة فالربح 300.</p>
                <p>لذلك يختلف الرقمان إذا وُجدت فواتير لم تُحصّل بعد، أو حُصّلت مبالغ من عمليات قديمة في هذه الفترة.</p>
              </div>
            </details>

            <Panel title="يومًا بيوم">{s.daily.length === 0 ? <Empty text="لا توجد أيام" /> : <div className="p-4"><DailyChart daily={s.daily} /></div>}</Panel>

            <div className="grid gap-5 lg:grid-cols-2">
              <Panel title="حركة الدرج">
                <dl className="divide-y divide-border text-sm">
                  <div className="flex justify-between px-4 py-2.5"><dt>إيداعات</dt><dd className="font-bold text-success">{formatEgp(s.treasury.capital.deposits)}</dd></div>
                  <div className="flex justify-between px-4 py-2.5"><dt>سحوبات</dt><dd className="font-bold">{formatEgp(s.treasury.capital.withdrawals)}</dd></div>
                  <div className="flex justify-between px-4 py-2.5"><dt>مشتريات ودفعات موردين</dt><dd className="font-bold">{formatEgp(s.treasury.capital.stockSpend)}</dd></div>
                </dl>
              </Panel>
              <Panel title="حركة الأرباح">
                <dl className="divide-y divide-border text-sm">
                  <div className="flex justify-between px-4 py-2.5"><dt>أرباح محصَّلة</dt><dd className="font-bold text-success">{formatEgp(s.treasury.profit.earned)}</dd></div>
                  <div className="flex justify-between px-4 py-2.5"><dt>سحوبات أرباح</dt><dd className="font-bold">{formatEgp(s.treasury.profit.withdrawn)}</dd></div>
                  <div className="flex justify-between px-4 py-2.5"><dt>محوَّل للدرج</dt><dd className="font-bold">{formatEgp(s.treasury.profit.transferred)}</dd></div>
                </dl>
              </Panel>
            </div>

            <Panel title="أكثر القطع استخداماً في الصيانة">
              {s.topItems.length === 0 ? <Empty text="لم تُستخدم قطع في هذه الفترة" /> : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[480px] text-sm">
                    <thead className="border-b border-border bg-background/70"><tr><th className={th}>القطعة</th><th className={th}>الكمية</th><th className={th}>المبيعات</th><th className={th}>الربح</th></tr></thead>
                    <tbody className="divide-y divide-border">
                      {s.topItems.map((i) => <tr key={i.itemId}><td className="px-3 py-2.5 font-semibold">{itemLabel(i.name, i.brand)}</td><td className="px-3 py-2.5">{i.quantity}</td><td className="px-3 py-2.5">{formatEgp(i.revenue)}</td><td className="px-3 py-2.5 font-bold text-success">{formatEgp(i.profit)}</td></tr>)}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>

            <p className="text-xs text-muted">الأقسام التالية حالتها «الآن» وليست خاصة بالفترة.</p>
            <div className="grid gap-5 lg:grid-cols-3">
              <Panel title="عملاء عليهم مبالغ">
                {s.debtors.length === 0 ? <Empty text="لا توجد مبالغ متبقية" /> : <ul className="divide-y divide-border text-sm">{s.debtors.map((c) => <li key={c.customerId} className="flex justify-between px-4 py-2.5"><span className="font-semibold">{c.name}</span><span className="font-bold text-warning">{formatEgp(c.outstanding)}</span></li>)}</ul>}
              </Panel>
              <Panel title="مستحقات الموردين">
                {s.supplierDebts.length === 0 ? <Empty text="لا توجد مستحقات" /> : <ul className="divide-y divide-border text-sm">{s.supplierDebts.map((x) => <li key={x.supplierId} className="flex justify-between px-4 py-2.5"><span className="font-semibold">{x.name}</span><span className="font-bold text-warning">{formatEgp(x.outstanding)}</span></li>)}</ul>}
              </Panel>
              <Panel title={shortagesAllowed === false ? 'نواقص المخزون' : `نواقص المخزون (${s.stock.outOfStock} نافد · ${s.stock.lowStock} منخفض)`}>
                {shortagesAllowed === false ? (
                  <div className="p-4"><FeatureLocked feature="shortages" /></div>
                ) : s.lowStock.length === 0 ? <Empty text="لا توجد نواقص" /> : (
                  <ul className="divide-y divide-border text-sm">
                    {s.lowStock.slice(0, 12).map((a) => <li key={a.itemId} className="flex justify-between px-4 py-2.5"><span className="font-semibold">{itemLabel(a.name, a.brand)}</span><span className={cn('font-bold', a.stockStatus === 'out' ? 'text-danger' : 'text-warning')}>{a.stockStatus === 'out' ? 'نافد' : `باقي ${a.quantity}`}</span></li>)}
                  </ul>
                )}
                {s.lowStock.length > 12 && <Link to="/inventory?status=low" className="block border-t border-border px-4 py-2.5 text-sm font-semibold text-primary print:hidden">عرض كل النواقص في المخزون</Link>}
              </Panel>
            </div>
          </>
        )}
      {s && <SendReportDialog open={sending} onOpenChange={setSending} report={s} shop={shop} />}
    </div>
  );
}
