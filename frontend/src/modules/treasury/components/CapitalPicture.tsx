import { AlertTriangle, CheckCircle2, Landmark, Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InfoTip } from '@/components/InfoTip';
import { SignedMoney } from '@/components/SignedMoney';
import { cn } from '@/lib/cn';
import { formatEgp } from '@/lib/money';
import { capitalBarShares, type CapitalGap, type CapitalOverview } from '../lib/capitalOverview';

/** What the owner can do about the capital figure: set/edit it, settle a deficit (deposit or lower the figure), settle a surplus (raise the figure or take the extra out). */
export type CapitalAction = 'set' | 'deposit' | 'lower' | 'raise' | 'withdraw';

function Legend({ dot, label, hint, amount, pct, tone }: { dot: string; label: string; hint?: string; amount: number; pct: number; tone?: string }) {
  return (
    <li className="flex items-center gap-2.5">
      <span className={cn('size-3 shrink-0 rounded-full', dot)} aria-hidden="true" />
      <span className="flex-1 text-sm"><span className="font-semibold">{label}</span>{hint && <span className="ms-1.5 text-xs text-muted">{hint}</span>}</span>
      <span className="text-xs text-muted">{pct}%</span>
      <span className={cn('min-w-24 text-end text-sm font-extrabold', tone)}>{formatEgp(amount)}</span>
    </li>
  );
}

/** The balance line under the bar: «متوازن» / the deficit with its two ways out / the surplus with its two ways out. */
function GapNotice({ gap, ov, drawer, onAction }: { gap: CapitalGap; ov: CapitalOverview; drawer: number; onAction: (a: CapitalAction) => void }) {
  if (gap.balanced) {
    return <p className="mt-3 flex items-center gap-2 rounded-lg bg-success-soft p-3 text-sm font-bold text-success"><CheckCircle2 size={16} aria-hidden="true" />متوازن: الدرج + البضاعة = رأس المال</p>;
  }
  const deficit = gap.deficit > 0;
  const canWithdraw = !deficit && gap.surplus <= drawer;
  return (
    <div role="status" className={cn('mt-3 rounded-lg p-3', deficit ? 'bg-danger-soft' : 'bg-warning-soft')}>
      <p className={cn('flex items-center gap-2 text-sm font-extrabold', deficit ? 'text-danger' : 'text-warning')}>
        <AlertTriangle size={16} aria-hidden="true" />
        {deficit ? `عجز ${formatEgp(gap.deficit)}` : `زيادة ${formatEgp(gap.surplus)}`}
        <span className="text-xs font-semibold">{deficit ? 'الموجود أقل من رأس المال' : 'الموجود أكبر من رأس المال'}</span>
      </p>
      <div className="mt-2.5 flex flex-wrap gap-2">
        {deficit ? (<>
          <Button size="sm" onClick={() => onAction('deposit')}>إيداع {formatEgp(gap.deficit)}</Button>
          <Button size="sm" variant="outline" onClick={() => onAction('lower')}>خفض رأس المال إلى {formatEgp(ov.total)}</Button>
        </>) : (<>
          <Button size="sm" onClick={() => onAction('raise')}>رفع رأس المال إلى {formatEgp(ov.total)}</Button>
          {canWithdraw && <Button size="sm" variant="outline" onClick={() => onAction('withdraw')}>سحب {formatEgp(gap.surplus)}</Button>}
        </>)}
      </div>
    </div>
  );
}

/**
 * All the shop's money in one picture. With a FIXED capital figure the big number is that figure; the bar shows cash, goods and the missing part (deficit),
 * and under it the owner settles any gap. Without a figure it is the plain sum (drawer + goods) with a button to fix it.
 */
export function CapitalPicture({ ov, gap, onAction }: { ov: CapitalOverview | null; gap: CapitalGap | null; onAction: (a: CapitalAction) => void }) {
  const sh = ov ? capitalBarShares(ov, gap) : { cash: 0, goods: 0, missing: 0 };
  const big = gap ? gap.target : ov?.total;
  return (
    <section aria-label="رأس المال الإجمالي" className="flex flex-col rounded-2xl border border-border bg-card p-5 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
      <div className="flex items-center gap-2.5">
        <span className="flex size-9 items-center justify-center rounded-xl bg-info-soft text-info" aria-hidden="true"><Landmark size={18} /></span>
        <span className="text-sm font-bold text-muted">رأس المال{gap ? ' (ثابت)' : ' الإجمالي'}</span>
        <InfoTip label="ما هو رأس المال؟">رأس المال رقم ثابت أنت اللي بتحدده. الموجود فعلياً = الفلوس اللي في الدرج + تمن شراء البضاعة. لو الموجود أقل يظهر عجز: تعالجه بإيداع الفرق أو بخفض رأس المال. لو أكبر (مثلاً بضاعة اشتريتها بالآجل) تظهر زيادة. الأرباح مش داخلة فيه.</InfoTip>
        {gap && <Button size="icon" variant="ghost" className="ms-auto" aria-label="تعديل رأس المال" onClick={() => onAction('set')}><Pencil size={15} /></Button>}
      </div>
      <div className="my-2 text-4xl font-extrabold text-primary">{big === undefined ? '—' : formatEgp(big)}</div>

      {!gap && ov && (
        <Button size="sm" variant="soft" className="mb-3 self-start" onClick={() => onAction('set')}>تثبيت رأس المال</Button>
      )}
      {gap && ov && <p className="-mt-1 mb-2 text-xs text-muted">الموجود فعلياً (درج + بضاعة): <span className="font-bold text-foreground">{formatEgp(ov.total)}</span></p>}

      <div className="flex h-3 overflow-hidden rounded-full bg-background" role="img" aria-label={`نقدي ${sh.cash}% وبضاعة ${sh.goods}%${sh.missing ? ` وعجز ${sh.missing}%` : ''}`}>
        <div className="h-full bg-primary transition-[width]" style={{ width: `${sh.cash}%` }} />
        <div className="h-full bg-warning transition-[width]" style={{ width: `${sh.goods}%` }} />
        <div className="h-full bg-danger/60 transition-[width]" style={{ width: `${sh.missing}%` }} />
      </div>
      <ul className="mt-3 space-y-2">
        <Legend dot="bg-primary" label="نقدي في الدرج" amount={ov?.drawer ?? 0} pct={sh.cash} />
        <Legend dot="bg-warning" label="بضاعة في المخزون" hint="بسعر الشراء" amount={ov?.stock ?? 0} pct={sh.goods} />
        {gap && gap.deficit > 0 && <Legend dot="bg-danger/60" label="عجز" amount={gap.deficit} pct={sh.missing} tone="text-danger" />}
      </ul>
      {gap && ov && <GapNotice gap={gap} ov={ov} drawer={ov.drawer} onAction={onAction} />}

      <div className="mt-4 space-y-1.5 border-t border-border pt-3">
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
