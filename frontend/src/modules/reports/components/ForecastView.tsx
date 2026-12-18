import type { Advice, ForecastData, ForecastPoint, MonthStat } from '@shared/types/reports';
import { AlertTriangle, CheckCircle2, Info, TrendingDown, TrendingUp } from 'lucide-react';
import type { ReactNode } from 'react';
import { Card } from '@/components/ui/card';
import { cn } from '@/lib/cn';
import { formatEgp } from '@/lib/money';
import { monthLabel } from '@/modules/home/lib/months';
import { useForecast } from '../hooks/useReport';
import { ErrorState } from '@/components/ErrorState';

const CONFIDENCE = { low: { text: 'تقريبي جداً', cls: 'bg-danger-soft text-danger' }, medium: { text: 'متوسطة الدقة', cls: 'bg-warning-soft text-warning' }, high: { text: 'دقة جيدة', cls: 'bg-success-soft text-success' } } as const;
const th = 'whitespace-nowrap px-3 py-2 text-start text-xs font-bold text-muted';

/** +12% / −8% / "—" (nothing to compare with). */
export function changePct(now: number, before: number): number | null {
  if (before <= 0) return null;
  return Math.round(((now - before) / before) * 100);
}
function Change({ pct }: { pct: number | null }) {
  if (pct === null) return <span className="text-muted">—</span>;
  const up = pct >= 0;
  return <span className={cn('inline-flex items-center gap-1 font-bold', up ? 'text-success' : 'text-danger')}>{up ? <TrendingUp size={13} /> : <TrendingDown size={13} />}<span className="ltr">{up ? '+' : '−'}{Math.abs(pct)}%</span></span>;
}
function Stat({ title, value, hint, tone, badge }: { title: string; value: string; hint?: ReactNode; tone?: string; badge?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-border bg-card px-4 py-3 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
      <span className="flex items-center justify-between gap-2 text-xs font-semibold text-muted">{title}{badge}</span>
      <span className={cn('text-xl font-extrabold', tone)}>{value}</span>
      {hint && <span className="text-[11px] leading-snug text-muted/80">{hint}</span>}
    </div>
  );
}
function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <Card className="overflow-hidden"><h2 className="border-b border-border px-4 py-3 font-bold">{title}</h2>{children}</Card>;
}

const ADVICE_STYLE: Record<Advice['level'], { icon: ReactNode; cls: string }> = {
  good: { icon: <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-success" />, cls: 'border-success/30 bg-success-soft/40' },
  warn: { icon: <AlertTriangle size={18} className="mt-0.5 shrink-0 text-warning" />, cls: 'border-warning/40 bg-warning-soft/50' },
  info: { icon: <Info size={18} className="mt-0.5 shrink-0 text-primary" />, cls: 'border-primary/30 bg-primary-soft/40' },
};

/** Past months as solid bars (profit), the month in progress shows what is earned so far inside its projected bar, the coming ones are pale with a range line. */
function ProfitChart({ months, next, projected, low, high }: { months: MonthStat[]; next: ForecastPoint[]; projected: number; low: number; high: number }) {
  const bars = [
    ...months.map((m) => ({ key: m.key, value: m.isCurrent ? projected : m.profit, solid: m.isCurrent ? m.profit : m.profit, kind: m.isCurrent ? 'current' as const : 'past' as const, low: m.isCurrent ? low : m.profit, high: m.isCurrent ? high : m.profit })),
    ...next.map((n) => ({ key: n.key, value: n.expected, solid: 0, kind: 'future' as const, low: n.low, high: n.high })),
  ];
  const max = Math.max(1, ...bars.map((b) => Math.max(b.value, b.high)));
  const pct = (v: number): string => `${(Math.max(v, 0) / max) * 100}%`;
  return (
    <div>
      <div className="flex items-end gap-2 overflow-x-auto pb-1" style={{ height: 200 }} role="img" aria-label="الربح الشهري والتوقعات">
        {bars.map((b) => (
          <div key={b.key} tabIndex={0} title={`${monthLabel(b.key)} — ${b.kind === 'past' ? 'ربح' : 'متوقع'} ${formatEgp(b.value)}${b.kind === 'past' ? '' : ` (من ${formatEgp(b.low)} إلى ${formatEgp(b.high)})`}`}
            className="relative flex h-full min-w-10 flex-1 items-end justify-center rounded outline-none hover:bg-primary-soft/50 focus:bg-primary-soft/50">
            <div className={cn('relative w-3/4 max-w-12 rounded-t', b.kind === 'past' ? 'bg-success' : 'border border-dashed border-success bg-success/20')} style={{ height: pct(b.value) }}>
              {b.kind === 'current' && <div className="absolute inset-x-0 bottom-0 rounded-t bg-success" style={{ height: b.value > 0 ? `${(b.solid / b.value) * 100}%` : '0%' }} />}
            </div>
            {b.kind !== 'past' && b.high > b.low && <div className="absolute w-0.5 bg-foreground/50" style={{ bottom: pct(b.low), height: `${((b.high - b.low) / max) * 100}%` }} />}
          </div>
        ))}
      </div>
      <div className="flex gap-2 text-[10px] text-muted">
        {bars.map((b) => <span key={b.key} className={cn('min-w-10 flex-1 text-center', b.kind !== 'past' && 'font-bold text-foreground')}>{monthLabel(b.key).split(' ')[0]}</span>)}
      </div>
      <div className="mt-2 flex flex-wrap gap-4 text-xs text-muted">
        <span className="flex items-center gap-1.5"><i className="inline-block size-2.5 rounded-sm bg-success" />ربح فعلي</span>
        <span className="flex items-center gap-1.5"><i className="inline-block size-2.5 rounded-sm border border-dashed border-success bg-success/20" />متوقع</span>
        <span className="flex items-center gap-1.5"><i className="inline-block h-3 w-0.5 bg-foreground/50" />المدى المحتمل</span>
      </div>
    </div>
  );
}

export function ForecastView() {
  const q = useForecast(12);
  const d: ForecastData | undefined = q.data;
  if (q.isError) return <ErrorState title="تعذّر تحميل التوقعات." error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  if (!d) return <p className="p-10 text-center text-muted">جارٍ التحميل…</p>;

  const c = d.current;
  const conf = CONFIDENCE[d.confidence];
  const prevPct = c.vsPrevious ? changePct(c.vsPrevious.profitNow, c.vsPrevious.profitPrevSamePoint) : null;
  const rows = [...d.months].reverse();
  const noData = d.months.length === 0;

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat title={`متوقع نهاية ${monthLabel(c.key)}`} value={formatEgp(c.projected)} tone="text-success" badge={<span className={cn('rounded px-1.5 py-0.5 text-[10px] font-bold', conf.cls)}>{conf.text}</span>}
          hint={`المدى المحتمل من ${formatEgp(c.projectedLow)} إلى ${formatEgp(c.projectedHigh)}`} />
        <Stat title="ربح الشهر حتى الآن" value={formatEgp(c.profitSoFar)} hint={`يوم ${c.day} من ${c.daysInMonth}`} />
        <Stat title="المقارنة بالوقت نفسه من الشهر الماضي" value={prevPct === null ? '—' : `${prevPct >= 0 ? '+' : '−'}${Math.abs(prevPct)}%`} tone={prevPct === null ? undefined : prevPct >= 0 ? 'text-success' : 'text-danger'}
          hint={c.vsPrevious ? `كان في اليوم نفسه من الشهر الماضي ${formatEgp(c.vsPrevious.profitPrevSamePoint)}` : 'لا يوجد شهر سابق للمقارنة'} />
        <Stat title="متوسط الشهور الكاملة" value={c.vsAverage ? formatEgp(c.vsAverage.average) : '—'} hint={d.completeMonths ? `من ${d.completeMonths} ${d.completeMonths === 1 ? 'شهر' : 'شهور'}` : 'لا يوجد شهر كامل بعد'} />
      </div>

      <Panel title="نصائح من أرقامك">
        <ul className="space-y-2 p-4">
          {d.advice.map((a) => (
            <li key={a.id} className={cn('flex items-start gap-3 rounded-lg border px-3 py-2.5 text-sm leading-relaxed', ADVICE_STYLE[a.level].cls)}>{ADVICE_STYLE[a.level].icon}<span>{a.text}</span></li>
          ))}
        </ul>
      </Panel>

      <Panel title="الربح الشهري والتوقعات">
        {noData ? <p className="p-6 text-center text-sm text-muted">لا توجد عمليات كافية للرسم بعد</p> : (
          <div className="space-y-4 p-4">
            <ProfitChart months={d.months} next={d.next} projected={c.projected} low={c.projectedLow} high={c.projectedHigh} />
            <div className="grid gap-3 sm:grid-cols-3">
              {d.next.map((n) => (
                <div key={n.key} className="rounded-xl border border-border bg-card px-4 py-3">
                  <div className="text-xs font-semibold text-muted">{monthLabel(n.key)}</div>
                  <div className="text-lg font-extrabold text-success">{formatEgp(n.expected)}</div>
                  <div className="text-[11px] text-muted/80">من {formatEgp(n.low)} إلى {formatEgp(n.high)}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </Panel>

      <Panel title="مقارنة الشهور">
        {noData ? <p className="p-6 text-center text-sm text-muted">لا توجد شهور بعد</p> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="border-b border-border bg-surface"><tr>
                <th className={th}>الشهر</th><th className={th}>المستلمة</th><th className={th}>المسلّمة</th><th className={th}>المحصَّل</th><th className={th}>قيمة الفواتير</th><th className={th}>هامش الربح</th><th className={th}>الربح</th><th className={th}>التغيّر</th>
              </tr></thead>
              <tbody className="divide-y divide-border">
                {rows.map((m, i) => {
                  const before = rows[i + 1];
                  // the month in progress is compared with the previous month at the same point, not with the whole month
                  const pct = m.isCurrent ? prevPct : before ? changePct(m.profit, before.profit) : null;
                  return (
                    <tr key={m.key} className={cn(m.isCurrent && 'bg-primary-soft/30')}>
                      <td className="px-3 py-2.5 font-bold">{monthLabel(m.key)}{m.isCurrent && <span className="ms-2 rounded bg-primary-soft px-1.5 py-0.5 text-[10px] font-bold text-primary">جارٍ</span>}</td>
                      <td className="px-3 py-2.5">{m.received}</td><td className="px-3 py-2.5">{m.delivered}</td>
                      <td className="px-3 py-2.5">{formatEgp(m.collected)}</td><td className="px-3 py-2.5">{formatEgp(m.sales)}</td>
                      <td className="px-3 py-2.5">{m.marginPct === null ? '—' : <span className="ltr">{m.marginPct}%</span>}</td>
                      <td className="px-3 py-2.5 font-bold text-success">{formatEgp(m.profit)}</td>
                      <td className="px-3 py-2.5"><Change pct={pct} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <p className="rounded-xl border border-border bg-card px-4 py-3 text-xs leading-relaxed text-muted">
        كيف تُحسب التوقعات؟ حساب إحصائي بسيط: متوسط آخر 3 شهور (الأحدث بوزن أكبر) مضافًا إليه نصف الاتجاه الأخير، وللشهر الجاري تُجمع سرعة الربح حتى الآن مع مستوى الشهور السابقة. يعكس المدى المحتمل تذبذب الشهور، ويتسع كلما ابتعد الشهر. تُحسب الأرباح بتاريخ الدفع، فالجهاز المستلم في شهر والمسلّم في الشهر التالي يُحسب ربحه في شهر التسليم. التوقع ليس ضمانًا، ويتحسن كلما زادت البيانات.
      </p>
    </div>
  );
}
