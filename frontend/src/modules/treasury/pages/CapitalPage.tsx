import { ArrowDownToLine, ArrowUpFromLine, Scale } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useDashboard } from '@/modules/home/hooks/useDashboard';
import { CapitalPicture, type CapitalAction } from '../components/CapitalPicture';
import { CapitalTargetDialog } from '../components/CapitalTargetDialog';
import { DrawerHero } from '../components/DrawerHero';
import { LedgerPanel } from '../components/LedgerPanel';
import { MoneyActionDialog, type MoneyAction } from '../components/MoneyActionDialog';
import { useTreasurySummary } from '../hooks/useTreasury';
import { capitalGap, capitalOverview } from '../lib/capitalOverview';

export function CapitalPage() {
  const sum = useTreasurySummary();
  const [action, setAction] = useState<MoneyAction | null>(null);
  const [prefill, setPrefill] = useState<number | null>(null);          // amount pre-filled in the money dialog (the deficit to deposit / surplus to take out)
  const [targetDlg, setTargetDlg] = useState<{ initial: number | null } | null>(null);
  const c = sum.data?.capital;
  const dash = useDashboard().data;
  const ov = c && dash ? capitalOverview(c.balance, dash.stock.inventoryValue, dash.suppliers.outstanding) : null;

  const gap = ov ? capitalGap(ov.total, c?.target) : null;

  const open = (a: MoneyAction, amount: number | null = null) => { setPrefill(amount); setAction(a); };
  const onCapital = (a: CapitalAction) => {
    if (!ov) return;
    if (a === 'set') setTargetDlg({ initial: c?.target ?? ov.total });
    else if (a === 'lower' || a === 'raise') setTargetDlg({ initial: ov.total });     // the figure that makes the shop balance
    else if (a === 'deposit') open('deposit', gap?.deficit ?? null);
    else open('withdraw', gap?.surplus ?? null);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-extrabold">الدرج</h1>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => open('deposit')}><ArrowDownToLine size={18} />إيداع</Button>
          <Button variant="outline" onClick={() => open('withdraw')}><ArrowUpFromLine size={18} />سحب</Button>
          <Button variant="outline" onClick={() => open('adjustCapital')}><Scale size={18} />ضبط الرصيد</Button>
        </div>
      </div>

      {c && c.balance < 0 && <p role="alert" className="rounded-lg bg-warning-soft p-3 text-sm text-warning">رصيد الدرج سالب. راجع المشتريات والدفعات للموردين، أو أودع مبلغاً أو اضبط الرصيد.</p>}

      <div className="grid gap-4 lg:grid-cols-[1fr_1.15fr]">
        <DrawerHero balance={c?.balance} deposits={c?.monthDeposits} withdrawals={c?.monthWithdrawals} stockSpend={c?.monthStockSpend} loading={sum.isPending} />
        <CapitalPicture ov={ov} gap={gap} onAction={onCapital} />
      </div>

      <LedgerPanel side="capital" />
      <MoneyActionDialog action={action} balance={c?.balance ?? 0} initialAmount={prefill} onClose={() => setAction(null)} />
      <CapitalTargetDialog open={targetDlg !== null} current={c?.target ?? null} total={ov?.total ?? 0} initial={targetDlg?.initial ?? null} onClose={() => setTargetDlg(null)} />
    </div>
  );
}
