import { ArrowDownToLine, ArrowUpFromLine, CheckCircle2, Landmark, Pencil, TriangleAlert } from 'lucide-react';
import { InfoTip } from '@/components/InfoTip';
import { SignedMoney } from '@/components/SignedMoney';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { formatEgp, type Piastres } from '@/lib/money';
import { capitalGap, type CapitalOverview } from '../lib/capitalOverview';
import type { CapitalExplain } from '../lib/capitalExplain';

function Legend({ dot, label, hint, amount, tone }: { dot: string; label: string; hint?: string; amount: number; tone?: string }) {
  return (
    <li className="flex items-center gap-2.5">
      <span className={cn('size-3 shrink-0 rounded-full', dot)} aria-hidden="true" />
      <span className="flex-1 text-sm"><span className="font-semibold">{label}</span>{hint && <span className="ms-1.5 text-xs text-muted">{hint}</span>}</span>
      <span className={cn('min-w-24 text-end text-sm font-extrabold', tone)}>{formatEgp(amount)}</span>
    </li>
  );
}

const KIND_BADGE: Record<CapitalExplain['lines'][number]['id'], { label: string; cls: string }> = {
  owner: { label: 'إيداع / سحب', cls: 'bg-info-soft text-info' },
  supplier: { label: 'مورد', cls: 'bg-warning/15 text-warning' },
  customers: { label: 'جهاز', cls: 'bg-primary/10 text-primary' },
  stockAdjust: { label: 'جرد', cls: 'bg-background text-muted ring-1 ring-border' },
  priceChange: { label: 'تعديل سعر', cls: 'bg-background text-muted ring-1 ring-border' },
  tools: { label: 'أدوات ومستلزمات', cls: 'bg-indigo-50 text-indigo-700' },
  other: { label: 'خطأ حساب؟', cls: 'bg-danger-soft text-danger ring-1 ring-danger/40' },
};

/** Compact answer to «where did this come from / where did it go»: one row per cause (type + amount + count); the operations open only on click. */
function GapExplanation({ explain, heading }: { explain: CapitalExplain; heading: string }) {
  if (explain.lines.length === 0) return null;
  // The unexplained difference first (it is the one that needs a look), then the biggest causes.
  const lines = [...explain.lines].sort((a, b) => (a.id === 'other' ? -1 : b.id === 'other' ? 1 : Math.abs(b.amount) - Math.abs(a.amount)));
  return (
    <div className="mt-3 rounded-lg bg-card/70 p-3">
      <p className="text-sm font-bold text-foreground">{heading}</p>
      <ul className="mt-2 divide-y divide-border">
        {lines.map((l) => {
          const badge = KIND_BADGE[l.id];
          const count = l.items.length + l.more;
          const row = (
            <div className="flex items-center gap-2">
              <SignedMoney amount={l.amount} className={cn('min-w-24 justify-end text-sm font-extrabold', l.amount > 0 ? 'text-success' : 'text-danger')} />
              <span className="flex-1 text-sm font-semibold text-foreground">{l.title}</span>
              <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold', badge.cls)}>{badge.label}</span>
              {count > 0 && <span className="shrink-0 text-[11px] font-semibold text-muted">{count} عملية</span>}
            </div>
          );
          if (l.items.length === 0) {
            return (
              <li key={l.id} className="py-2">
                {row}
                <p className="mt-1 text-xs leading-6 text-muted">{l.hint}</p>
              </li>
            );
          }
          return (
            <li key={l.id} className="py-2">
              <details className="group">
                <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">{row}</summary>
                <p className="mt-2 text-xs leading-6 text-muted">{l.hint}</p>
                <ul className="mt-2 max-h-56 space-y-1.5 overflow-y-auto rounded-lg border border-border bg-background p-2">
                  {l.items.map((it) => (
                    <li key={it.key} className="flex items-start gap-2 text-xs leading-5">
                      <div className="flex-1">
                        <span className="font-bold text-foreground">{it.title}</span>
                        {it.detail && <span className="block text-muted">{it.detail}</span>}
                      </div>
                      {it.amount !== null && <SignedMoney amount={it.amount} className={cn('shrink-0 font-bold', it.amount > 0 ? 'text-success' : 'text-danger')} />}
                    </li>
                  ))}
                  {l.more > 0 && <li className="text-xs text-muted">و{l.more} عملية أصغر أو أقدم لم تُعرض</li>}
                </ul>
              </details>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * The shop's capital as ONE FIXED number (set by the owner) against what the shop holds: the drawer + the goods at cost.
 * Holding less = a deficit, shown in red inside the bar, with the two ways out one click away: cover it with a deposit, or lower the capital to what exists.
 */
export function CapitalPicture({ ov, target, explain, onSet, onDeposit, onWithdraw }: {
  ov: CapitalOverview | null; target: Piastres | null; explain: CapitalExplain | null;
  onSet: () => void; onDeposit: (amount: Piastres) => void; onWithdraw: (amount: Piastres) => void;
}) {
  const gap = ov ? capitalGap(target, ov.drawer, ov.stock) : null;
  const cash = ov ? Math.max(0, ov.drawer) : 0;
  const goods = ov ? Math.max(0, ov.stock) : 0;
  const scale = Math.max(target ?? 0, cash + goods, 1);
  const w = (n: number) => `${(n / scale) * 100}%`;
  const shortAmount = gap?.state === 'short' ? gap.amount : 0;

  return (
    <section aria-label="رأس المال" className="flex flex-col rounded-2xl border border-border bg-card p-5 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
      <div className="flex items-center gap-2.5">
        <span className="flex size-9 items-center justify-center rounded-xl bg-info-soft text-info" aria-hidden="true"><Landmark size={18} /></span>
        <span className="text-sm font-bold text-muted">رأس المال</span>
        <InfoTip label="ما هو رأس المال؟">رأس المال رقم ثابت تحدده أنت، ولا يتغير بالبيع والشراء. تكون المقارنة مع الموجود فعليًا: الدرج + ثمن شراء البضاعة. إذا كان الموجود أقل ظهر عجز، وتحله بإيداع أو بتخفيض رأس المال.</InfoTip>
        <Button variant="ghost" size="sm" className="ms-auto" onClick={onSet}><Pencil size={14} />{target === null ? 'تحديد' : 'تعديل'}</Button>
      </div>

      <div className="my-2 text-4xl font-extrabold text-primary">{target === null ? (ov ? formatEgp(ov.total) : '—') : formatEgp(target)}</div>
      {target === null && <p className="-mt-1 mb-1 text-xs font-semibold text-warning">لم يُحدد رأس المال بعد: يظهر الآن مجموع الموجود</p>}

      <div className="flex h-3 overflow-hidden rounded-full bg-background" role="img" aria-label={`نقدي ${formatEgp(cash)}، بضاعة ${formatEgp(goods)}${shortAmount ? `، عجز ${formatEgp(shortAmount)}` : ''}`}>
        <div className="h-full bg-primary transition-[width]" style={{ width: w(cash) }} />
        <div className="h-full bg-warning transition-[width]" style={{ width: w(goods) }} />
        {shortAmount > 0 && <div className="h-full bg-danger/30 transition-[width] [background-image:repeating-linear-gradient(135deg,transparent_0_4px,rgba(214,64,58,0.55)_4px_6px)]" style={{ width: w(shortAmount) }} />}
      </div>
      <ul className="mt-3 space-y-2">
        <Legend dot="bg-primary" label="نقدي في الدرج" amount={ov?.drawer ?? 0} />
        <Legend dot="bg-warning" label="بضاعة في المخزون" hint="بسعر الشراء" amount={ov?.stock ?? 0} />
        {shortAmount > 0 && <Legend dot="bg-danger/40 ring-1 ring-danger" label="عجز" amount={shortAmount} tone="text-danger" />}
      </ul>

      {gap?.state === 'short' && (
        <div role="alert" className="mt-4 rounded-xl border border-danger/30 bg-danger-soft p-3">
          <div className="flex items-center gap-2 text-sm font-extrabold text-danger"><TriangleAlert size={16} aria-hidden="true" />عجز {formatEgp(gap.amount)} عن رأس المال</div>
          {explain && <GapExplanation explain={explain} heading="أين ذهب هذا العجز؟" />}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" onClick={() => onDeposit(gap.amount)}><ArrowDownToLine size={15} />أودع {formatEgp(gap.amount)} في الدرج</Button>
            <Button size="sm" variant="outline" onClick={onSet}>أو خفّض رأس المال إلى {formatEgp(gap.held)}</Button>
          </div>
        </div>
      )}
      {gap?.state === 'over' && (
        <div className="mt-4 rounded-xl border border-success/30 bg-success-soft p-3">
          <div className="flex items-center gap-2 text-sm font-extrabold text-success"><CheckCircle2 size={16} aria-hidden="true" />زيادة {formatEgp(gap.amount)} عن رأس المال</div>
          {explain && <GapExplanation explain={explain} heading="من أين جاءت هذه الزيادة؟" />}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {explain?.suggestedCapital != null && <Button size="sm" onClick={onSet}>ارفع رأس المال إلى {formatEgp(explain.suggestedCapital)}</Button>}
            {ov && ov.drawer >= gap.amount && <Button size="sm" variant="outline" onClick={() => onWithdraw(gap.amount)}><ArrowUpFromLine size={15} />أو اسحب {formatEgp(gap.amount)} من الدرج</Button>}
          </div>
          {explain?.suggestedCapital != null && <p className="mt-2 text-xs leading-6 text-muted">المبالغ المسجلة التي دخلت المحل أكثر من رأس المال، فرفعه إليها يجعل الأرقام متطابقة.</p>}
        </div>
      )}
      {gap?.state === 'balanced' && (
        <div className="mt-4 flex items-center gap-2 rounded-xl border border-success/30 bg-success-soft p-3 text-sm font-extrabold text-success"><CheckCircle2 size={16} aria-hidden="true" />الموجود = رأس المال: متوازن</div>
      )}

      <div className="mt-auto space-y-1.5 border-t border-border pt-3">
        <div className="mt-3 flex items-center justify-between text-sm">
          <span className="text-muted">مستحق للموردين</span>
          <SignedMoney amount={ov ? -ov.supplierDebt : 0} className={cn('font-bold', ov && ov.supplierDebt > 0 ? 'text-warning' : 'text-muted')} />
        </div>
        <div className="flex items-center justify-between">
          <span className="text-sm font-bold">الصافي بعد سداد الموردين</span>
          <span className="text-lg font-extrabold">{ov ? formatEgp(ov.net) : '—'}</span>
        </div>
      </div>
    </section>
  );
}
