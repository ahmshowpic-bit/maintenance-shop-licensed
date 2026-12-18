import { useState } from 'react';
import { toast } from 'sonner';
import { treasuryApi } from '@/api/treasury';
import { MoneyInput } from '@/components/MoneyInput';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { Field } from '@/components/ui/input';
import { formatEgp, type Piastres } from '@/lib/money';
import { useTreasuryWrite } from '../hooks/useTreasury';
import { capitalGap } from '../lib/capitalOverview';

/** Sets the shop's capital: one fixed number. It moves no money; it only changes what the drawer + goods are compared with. */
export function ShopCapitalDialog({ open, current, drawer, stock, suggested, onClose }: {
  open: boolean; current: Piastres | null; drawer: Piastres; stock: Piastres; suggested: Piastres; onClose: () => void;
}) {
  return open ? <Inner current={current} drawer={drawer} stock={stock} suggested={suggested} onClose={onClose} /> : null;
}

function Inner({ current, drawer, stock, suggested, onClose }: { current: Piastres | null; drawer: Piastres; stock: Piastres; suggested: Piastres; onClose: () => void }) {
  const [amount, setAmount] = useState<Piastres | null>(suggested > 0 ? suggested : current);
  const [error, setError] = useState('');
  const run = useTreasuryWrite((a: Piastres) => treasuryApi.setShopCapital({ amount: a }), () => { toast.success('تم تحديد رأس المال'); onClose(); });
  const gap = amount !== null && amount > 0 ? capitalGap(amount, drawer, stock) : null;

  const submit = () => {
    if (amount === null || amount <= 0) return setError('أدخل رأس المال');
    run.mutate(amount);
  };

  return (
    <DialogShell enterSubmits
      open onOpenChange={(o) => !o && onClose()} size="md" title="تحديد رأس المال" description="رقم ثابت تحدده أنت، ولا يتغير إلا إذا غيّرته بنفسك."
      footer={<><Button disabled={run.isPending} onClick={submit}>{run.isPending ? 'جارٍ الحفظ…' : 'حفظ رأس المال'}</Button><Button variant="outline" onClick={onClose}>إلغاء</Button></>}
    >
      <div className="space-y-4">
        <div className="grid grid-cols-3 gap-2 text-center text-sm">
          <div className="rounded-lg border border-border p-2.5"><div className="text-xs text-muted">الدرج</div><div className="font-extrabold">{formatEgp(drawer)}</div></div>
          <div className="rounded-lg border border-border p-2.5"><div className="text-xs text-muted">البضاعة</div><div className="font-extrabold">{formatEgp(stock)}</div></div>
          <div className="rounded-lg border border-border bg-primary-soft p-2.5 text-primary"><div className="text-xs">الموجود الآن</div><div className="font-extrabold">{formatEgp(drawer + stock)}</div></div>
        </div>
        <Field label="رأس المال (ج.م)" htmlFor="sc-amount" required error={error || undefined}>
          <MoneyInput id="sc-amount" autoFocus value={amount} onChange={(v) => { setAmount(v); setError(''); }} />
        </Field>
        {gap && !error && (
          <p className={gap.state === 'short' ? 'rounded-lg bg-warning-soft p-3 text-sm font-semibold text-warning' : 'rounded-lg bg-success-soft p-3 text-sm font-semibold text-success'}>
            {gap.state === 'short' ? `هيظهر عجز ${formatEgp(gap.amount)}` : gap.state === 'over' ? `هتظهر زيادة ${formatEgp(gap.amount)}` : 'الموجود = رأس المال: متوازن'}
          </p>
        )}
      </div>
    </DialogShell>
  );
}
