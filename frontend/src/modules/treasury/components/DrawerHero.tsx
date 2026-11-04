import { ArrowDownToLine, ArrowUpFromLine, CalendarDays, Truck, Wallet, type LucideIcon } from 'lucide-react';
import { InfoTip } from '@/components/InfoTip';
import { SignedMoney } from '@/components/SignedMoney';
import { cn } from '@/lib/cn';
import { formatEgp, type Piastres } from '@/lib/money';

function FlowRow({ Icon, chip, label, amount }: { Icon: LucideIcon; chip: string; label: string; amount: Piastres }) {
  return (
    <li className="flex items-center gap-2.5">
      <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-full', chip)} aria-hidden="true"><Icon size={16} /></span>
      <span className="flex-1 text-sm font-semibold">{label}</span>
      <SignedMoney amount={amount} className={cn('text-sm font-extrabold', amount === 0 && 'text-muted')} />
    </li>
  );
}

/** The cash in the drawer right now, as one big number, and under it what moved this month: money in, money out, and what went to goods and suppliers. */
export function DrawerHero({ balance, deposits, withdrawals, stockSpend, loading }: {
  balance: Piastres | undefined; deposits: Piastres | undefined; withdrawals: Piastres | undefined; stockSpend: Piastres | undefined; loading: boolean;
}) {
  const ready = !loading && balance !== undefined;
  const negative = ready && balance < 0;
  return (
    <section aria-label="رصيد الدرج" className={cn('flex flex-col rounded-2xl border p-5 shadow-[0_1px_2px_rgba(16,24,40,0.04)]', negative ? 'border-danger/30 bg-danger-soft' : 'border-border bg-card')}>
      <div className="flex items-center gap-2.5">
        <span className="flex size-9 items-center justify-center rounded-xl bg-primary-soft text-primary" aria-hidden="true"><Wallet size={18} /></span>
        <span className="text-sm font-bold text-muted">في الدرج الآن</span>
        <InfoTip label="ما هو الدرج؟">الدرج هو الفلوس السايلة اللي بتشتري بيها وبتسدد الموردين. تمن القطعة بيرجع هنا لما تتباع، وربحها بيروح لصفحة الأرباح لوحده.</InfoTip>
      </div>
      <div className={cn('my-2 text-4xl font-extrabold', negative && 'text-danger')}>{ready ? formatEgp(balance) : '—'}</div>

      <div className="mt-auto border-t border-border pt-3">
        <div className="mb-2.5 inline-flex items-center gap-1.5 rounded-full bg-primary-soft px-2.5 py-0.5 text-xs font-bold text-primary"><CalendarDays size={13} aria-hidden="true" />حركة هذا الشهر</div>
        <ul className="space-y-2.5">
          <FlowRow Icon={ArrowDownToLine} chip="bg-success-soft text-success" label="دخل الدرج (إيداعات)" amount={loading ? 0 : (deposits ?? 0)} />
          <FlowRow Icon={ArrowUpFromLine} chip="bg-danger-soft text-danger" label="خرج من الدرج (سحوبات)" amount={loading ? 0 : -(withdrawals ?? 0)} />
          <FlowRow Icon={Truck} chip="bg-warning-soft text-warning" label="بضاعة وموردين" amount={loading ? 0 : -(stockSpend ?? 0)} />
        </ul>
      </div>
    </section>
  );
}
