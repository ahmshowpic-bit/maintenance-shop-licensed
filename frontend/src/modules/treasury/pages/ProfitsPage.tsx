import { ArrowUpFromLine, Landmark, Scale } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { InfoTip } from '@/components/InfoTip';
import { cn } from '@/lib/cn';
import { formatEgp } from '@/lib/money';
import { BalanceCard } from '../components/BalanceCard';
import { LedgerPanel } from '../components/LedgerPanel';
import { MoneyActionDialog, type MoneyAction } from '../components/MoneyActionDialog';
import { useProfitEarned, useTreasurySummary } from '../hooks/useTreasury';
import { compareEarned, previousMonthSameSpan } from '../lib/compare';
import { cairoDay } from '../lib/range';

export function ProfitsPage() {
  const sum = useTreasurySummary();
  const [action, setAction] = useState<MoneyAction | null>(null);
  const p = sum.data?.profit;
  const span = previousMonthSameSpan(cairoDay(Date.now()));
  const prev = useProfitEarned(span.from, span.to);
  const trend = p && prev.data !== undefined ? compareEarned(p.monthEarned, prev.data) : null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-extrabold">الأرباح</h1>
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => setAction('withdrawProfit')}><ArrowUpFromLine size={18} />سحب أرباح</Button>
          <Button variant="outline" onClick={() => setAction('transferProfit')}><Landmark size={18} />تحويل لرأس المال</Button>
          {/* a correction, not a daily action: smaller, apart from the others, and it asks for a second confirmation */}
          <span className="mx-1 h-6 w-px bg-border" aria-hidden="true" />
          <Button variant="ghost" size="sm" className="text-muted" onClick={() => setAction('adjustProfit')}><Scale size={15} />ضبط الرصيد</Button>
        </div>
      </div>

      {p && p.balance < 0 && <p role="alert" className="rounded-lg bg-warning-soft p-3 text-sm text-warning">رصيد الأرباح سالب (غالباً بسبب حذف عملية صيانة بعد سحب أرباحها). لا يمكن السحب أو التحويل حتى يعود الرصيد موجباً.</p>}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <BalanceCard title="رصيد الأرباح" value={p?.balance} tone={p && p.balance < 0 ? 'danger' : 'success'} loading={sum.isPending}
          info={<InfoTip label="كيف يُحسب رصيد الأرباح؟">
            <p className="font-bold">كيف يُحسب الرصيد؟</p>
            <p className="mt-1">أرباح العمليات التي تم تحصيلها، ناقص ما سحبته، ناقص ما حوّلته لرأس المال، مع أي تصحيح من «ضبط الرصيد».</p>
            <p className="mt-2 text-muted">في «التقارير»، رقم «ربح العمليات (على الفواتير)» يُحسب على قيمة الفواتير حتى لو لم تُحصَّل بعد، لذلك قد يزيد عن الأرباح هنا. الأرباح هنا هي المحصَّلة فعلاً.</p>
          </InfoTip>} />
        <BalanceCard title="أرباح هذا الشهر" value={p?.monthEarned} tone="success" loading={sum.isPending}
          footer={trend && <span className={cn('text-xs font-semibold', trend.dir === 'up' ? 'text-success' : trend.dir === 'down' ? 'text-danger' : 'text-muted')}
            title={prev.data !== undefined ? `نفس الفترة من الشهر الماضي: ${formatEgp(prev.data)}` : undefined}>{trend.text}</span>} />
        <BalanceCard title="سحوبات هذا الشهر" value={p?.monthWithdrawn} loading={sum.isPending} />
        <BalanceCard title="محوَّل لرأس المال هذا الشهر" value={p?.monthTransferred} loading={sum.isPending} />
      </div>

      <LedgerPanel side="profit" />
      <MoneyActionDialog action={action} balance={p?.balance ?? 0} onClose={() => setAction(null)} />
    </div>
  );
}
