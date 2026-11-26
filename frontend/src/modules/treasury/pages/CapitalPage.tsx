import { ArrowDownToLine, ArrowUpFromLine, Scale } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useDashboard } from '@/modules/home/hooks/useDashboard';
import { CapitalPicture } from '../components/CapitalPicture';
import { DrawerHero } from '../components/DrawerHero';
import { LedgerPanel } from '../components/LedgerPanel';
import { MoneyActionDialog, type MoneyAction } from '../components/MoneyActionDialog';
import { ShopCapitalDialog } from '../components/ShopCapitalDialog';
import { useCapitalFacts } from '../hooks/useCapitalFacts';
import { useTreasurySummary } from '../hooks/useTreasury';
import { explainCapitalGap } from '../lib/capitalExplain';
import { capitalOverview } from '../lib/capitalOverview';

export function CapitalPage() {
  const sum = useTreasurySummary();
  const [action, setAction] = useState<MoneyAction | null>(null);
  const [prefill, setPrefill] = useState<number | null>(null);
  const [setting, setSetting] = useState(false);
  const act = (a: MoneyAction, amount: number | null = null) => { setPrefill(amount); setAction(a); };
  const c = sum.data?.capital;
  const dash = useDashboard().data;
  const facts = useCapitalFacts().data;
  const explain = facts ? explainCapitalGap(facts, sum.data?.shopCapital ?? null) : null;
  const ov = c && dash ? capitalOverview(c.balance, dash.stock.inventoryValue, dash.suppliers.outstanding) : null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-extrabold">الدرج</h1>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => act('deposit')}><ArrowDownToLine size={18} />إيداع</Button>
          <Button variant="outline" onClick={() => act('withdraw')}><ArrowUpFromLine size={18} />سحب</Button>
          <Button variant="outline" onClick={() => act('adjustCapital')}><Scale size={18} />ضبط الرصيد</Button>
        </div>
      </div>

      {c && c.balance < 0 && <p role="alert" className="rounded-lg bg-warning-soft p-3 text-sm text-warning">رصيد الدرج سالب. راجع المشتريات والدفعات للموردين، أو أودع مبلغاً أو اضبط الرصيد.</p>}

      <div className="grid gap-4 lg:grid-cols-[1fr_1.15fr]">
        <DrawerHero balance={c?.balance} deposits={c?.monthDeposits} withdrawals={c?.monthWithdrawals} stockSpend={c?.monthStockSpend} loading={sum.isPending} />
        <CapitalPicture ov={ov} target={sum.data?.shopCapital ?? null} explain={explain} onSet={() => setSetting(true)} onDeposit={(a) => act('deposit', a)} onWithdraw={(a) => act('withdraw', a)} />
      </div>

      <LedgerPanel side="capital" />
      <MoneyActionDialog action={action} balance={c?.balance ?? 0} initialAmount={prefill} onClose={() => setAction(null)} />
      <ShopCapitalDialog open={setting} current={sum.data?.shopCapital ?? null} drawer={c?.balance ?? 0} stock={dash?.stock.inventoryValue ?? 0} suggested={ov?.total ?? 0} onClose={() => setSetting(false)} />
    </div>
  );
}
