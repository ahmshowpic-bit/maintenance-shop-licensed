import { ArrowUpFromLine, Landmark, Scale } from 'lucide-react';
import { useState } from 'react';
import { ActionMenu } from '@/components/ActionMenu';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { formatEgp } from '@/lib/money';
import { LedgerPanel } from '../components/LedgerPanel';
import { MoneyActionDialog, type MoneyAction } from '../components/MoneyActionDialog';
import { useFirstProfitDay, useProfitEarned, useTreasurySummary } from '../hooks/useTreasury';
import { compareWithMonth } from '../lib/compare';
import { previousMonths, sameSpan } from '../lib/months';
import { cairoDay } from '../lib/range';

/** Short on purpose: what is in the drawer, what came in this month (and how that compares), then the list of movements. */
export function ProfitsPage() {
  const sum = useTreasurySummary();
  const [action, setAction] = useState<MoneyAction | null>(null);
  const [pick, setPick] = useState<string | null>(null);
  const p = sum.data?.profit;
  const negative = !!p && p.balance < 0;

  const today = cairoDay(Date.now());
  const months = previousMonths(useFirstProfitDay(), today);
  const chosen = months.find((m) => m.key === pick) ?? months[0] ?? null;
  const span = chosen ? sameSpan(chosen.key, today) : null;
  const prev = useProfitEarned(span?.from ?? today, span?.to ?? today, span !== null);
  const result = p && chosen && prev.data !== undefined ? compareWithMonth(p.monthEarned, prev.data, chosen.name) : null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-extrabold">الأرباح</h1>
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => setAction('withdrawProfit')}><ArrowUpFromLine size={18} />سحب أرباح</Button>
          <Button variant="outline" onClick={() => setAction('transferProfit')}><Landmark size={18} />تحويل لرأس المال</Button>
          {/* a correction, not a daily action: out of the way, and it asks for a second confirmation */}
          <ActionMenu label="المزيد" entries={[{ label: 'ضبط الرصيد', icon: <Scale size={16} />, onSelect: () => setAction('adjustProfit') }]} />
        </div>
      </div>

      {negative && <p role="alert" className="rounded-lg bg-warning-soft p-3 text-sm text-warning">رصيد الأرباح سالب (غالباً بسبب حذف عملية صيانة بعد سحب أرباحها). لا يمكن السحب أو التحويل حتى يعود الرصيد موجباً.</p>}

      <div className="grid gap-4 md:grid-cols-[1.1fr_1fr]">
        <div className={cn('rounded-2xl border p-5', negative ? 'border-danger/30 bg-danger-soft text-danger' : 'border-success/30 bg-success-soft text-success')}>
          <div className="text-sm font-bold">رصيد أرباحك</div>
          <div className="my-1 text-4xl font-extrabold">{sum.isPending || !p ? '—' : formatEgp(p.balance)}</div>
          <div className="text-xs opacity-80">اللي اتحصّل فعلاً من العمليات، ناقص اللي سحبته</div>
        </div>

        <div className="flex flex-col gap-2 rounded-2xl border border-border bg-card p-5 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-bold text-muted">أرباح هذا الشهر</span>
            {months.length > 0 && (
              <label className="flex items-center gap-1.5 text-xs text-muted">قارن بـ
                <Select aria-label="الشهر المقارَن" className="h-8 w-auto rounded-full bg-primary-soft py-0 ps-3 pe-8 text-sm font-semibold text-primary" value={chosen?.key ?? ''} onChange={(e) => setPick(e.target.value)}>
                  {months.map((m) => <option key={m.key} value={m.key}>{m.name}</option>)}
                </Select>
              </label>
            )}
          </div>
          <span className="text-3xl font-extrabold text-success">{sum.isPending || !p ? '—' : formatEgp(p.monthEarned)}</span>
          <span className={cn('text-sm font-semibold', result?.dir === 'up' ? 'text-success' : result?.dir === 'down' ? 'text-danger' : 'text-muted')}>
            {months.length === 0 ? 'المقارنة بتظهر بعد أول شهر كامل' : result ? <>{result.text}{result.detail && <span className="ms-1 font-normal text-muted">{result.detail}</span>}</> : '…'}
          </span>
          {p && (p.monthWithdrawn > 0 || p.monthTransferred > 0) && (
            <span className="text-xs text-muted">
              {p.monthWithdrawn > 0 && <>سحبت {formatEgp(p.monthWithdrawn)}</>}
              {p.monthWithdrawn > 0 && p.monthTransferred > 0 && ' · '}
              {p.monthTransferred > 0 && <>حوّلت لرأس المال {formatEgp(p.monthTransferred)}</>}
            </span>
          )}
        </div>
      </div>

      <LedgerPanel side="profit" compact />
      <MoneyActionDialog action={action} balance={p?.balance ?? 0} onClose={() => setAction(null)} />
    </div>
  );
}
