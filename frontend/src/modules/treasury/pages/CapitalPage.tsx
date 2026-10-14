import { ArrowDownToLine, ArrowUpFromLine, Scale } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { BalanceCard } from '../components/BalanceCard';
import { LedgerPanel } from '../components/LedgerPanel';
import { MoneyActionDialog, type MoneyAction } from '../components/MoneyActionDialog';
import { useTreasurySummary } from '../hooks/useTreasury';

export function CapitalPage() {
  const sum = useTreasurySummary();
  const [action, setAction] = useState<MoneyAction | null>(null);
  const c = sum.data?.capital;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-extrabold">رأس المال</h1>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setAction('deposit')}><ArrowDownToLine size={18} />إيداع</Button>
          <Button variant="outline" onClick={() => setAction('withdraw')}><ArrowUpFromLine size={18} />سحب</Button>
          <Button variant="outline" onClick={() => setAction('adjustCapital')}><Scale size={18} />ضبط الرصيد</Button>
        </div>
      </div>

      {c && c.balance < 0 && <p role="alert" className="rounded-lg bg-warning-soft p-3 text-sm text-warning">رصيد رأس المال سالب. راجع المشتريات والدفعات للموردين، أو أودع مبلغاً أو اضبط الرصيد.</p>}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <BalanceCard title="رصيد رأس المال" value={c?.balance} tone={c && c.balance < 0 ? 'danger' : undefined} loading={sum.isPending} />
        <BalanceCard title="إيداعات هذا الشهر" value={c?.monthDeposits} tone="success" loading={sum.isPending} />
        <BalanceCard title="سحوبات هذا الشهر" value={c?.monthWithdrawals} loading={sum.isPending} />
        <BalanceCard title="مشتريات ودفعات موردين هذا الشهر" value={c?.monthStockSpend} loading={sum.isPending} />
      </div>

      <LedgerPanel side="capital" />
      <MoneyActionDialog action={action} balance={c?.balance ?? 0} onClose={() => setAction(null)} />
    </div>
  );
}
