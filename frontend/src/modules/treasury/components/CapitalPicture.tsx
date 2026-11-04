import { Landmark } from 'lucide-react';
import { InfoTip } from '@/components/InfoTip';
import { SignedMoney } from '@/components/SignedMoney';
import { cn } from '@/lib/cn';
import { formatEgp } from '@/lib/money';
import { capitalShares, type CapitalOverview } from '../lib/capitalOverview';

function Legend({ dot, label, hint, amount, pct }: { dot: string; label: string; hint?: string; amount: number; pct: number }) {
  return (
    <li className="flex items-center gap-2.5">
      <span className={cn('size-3 shrink-0 rounded-full', dot)} aria-hidden="true" />
      <span className="flex-1 text-sm"><span className="font-semibold">{label}</span>{hint && <span className="ms-1.5 text-xs text-muted">{hint}</span>}</span>
      <span className="text-xs text-muted">{pct}%</span>
      <span className="min-w-24 text-end text-sm font-extrabold">{formatEgp(amount)}</span>
    </li>
  );
}

/** All the shop's money in one picture: a bar split between cash and goods, the total above it, and below it what is owed to suppliers and what is left after paying them. */
export function CapitalPicture({ ov }: { ov: CapitalOverview | null }) {
  const sh = ov ? capitalShares(ov) : { cash: 0, goods: 0 };
  return (
    <section aria-label="رأس المال الإجمالي" className="flex flex-col rounded-2xl border border-border bg-card p-5 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
      <div className="flex items-center gap-2.5">
        <span className="flex size-9 items-center justify-center rounded-xl bg-info-soft text-info" aria-hidden="true"><Landmark size={18} /></span>
        <span className="text-sm font-bold text-muted">رأس المال الإجمالي</span>
        <InfoTip label="ما هو رأس المال؟">رأس المال = الفلوس اللي في الدرج + تمن شراء البضاعة اللي في المخزون. الأرباح مش داخلة فيه.</InfoTip>
      </div>
      <div className="my-2 text-4xl font-extrabold text-primary">{ov ? formatEgp(ov.total) : '—'}</div>

      <div className="flex h-3 overflow-hidden rounded-full bg-background" role="img" aria-label={`نقدي ${sh.cash}% وبضاعة ${sh.goods}%`}>
        <div className="h-full bg-primary transition-[width]" style={{ width: `${sh.cash}%` }} />
        <div className="h-full bg-warning transition-[width]" style={{ width: `${sh.goods}%` }} />
      </div>
      <ul className="mt-3 space-y-2">
        <Legend dot="bg-primary" label="نقدي في الدرج" amount={ov?.drawer ?? 0} pct={sh.cash} />
        <Legend dot="bg-warning" label="بضاعة في المخزون" hint="بسعر الشراء" amount={ov?.stock ?? 0} pct={sh.goods} />
      </ul>

      <div className="mt-auto space-y-1.5 border-t border-border pt-3">
        <div className="flex items-center justify-between text-sm">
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
