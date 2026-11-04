import { ArrowDownToLine, ArrowUpFromLine, Scale } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useDashboard } from '@/modules/home/hooks/useDashboard';
import { CapitalPicture } from '../components/CapitalPicture';
import { DrawerHero } from '../components/DrawerHero';
import { LedgerPanel } from '../components/LedgerPanel';
import { MoneyActionDialog, type MoneyAction } from '../components/MoneyActionDialog';
import { useTreasurySummary } from '../hooks/useTreasury';
import { capitalOverview } from '../lib/capitalOverview';

export function CapitalPage() {
  const sum = useTreasurySummary();
  const [action, setAction] = useState<MoneyAction | null>(null);
  const c = sum.data?.capital;
  const dash = useDashboard().data;
  const ov = c && dash ? capitalOverview(c.balance, dash.stock.inventoryValue, dash.suppliers.outstanding) : null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-extrabold">الدرج</h1>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setAction('deposit')}><ArrowDownToLine size={18} />إيداع</Button>
          <Button variant="outline" onClick={() => setAction('withdraw')}><ArrowUpFromLine size={18} />سحب</Button>
          <Button variant="outline" onClick={() => setAction('adjustCapital')}><Scale size={18} />ضبط الرصيد</Button>
        </div>
      </div>

      {c && c.balance < 0 && <p role="alert" className="rounded-lg bg-warning-soft p-3 text-sm text-warning">رصيد الدرج سالب. راجع المشتريات والدفعات للموردين، أو أودع مبلغاً أو اضبط الرصيد.</p>}

      <div className="grid gap-4 lg:grid-cols-[1fr_1.15fr]">
        <DrawerHero balance={c?.balance} deposits={c?.monthDeposits} withdrawals={c?.monthWithdrawals} stockSpend={c?.monthStockSpend} loading={sum.isPending} />
        <CapitalPicture ov={ov} />
      </div>

      <LedgerPanel side="capital" />
      <MoneyActionDialog action={action} balance={c?.balance ?? 0} onClose={() => setAction(null)} />
    </div>
  );
}
