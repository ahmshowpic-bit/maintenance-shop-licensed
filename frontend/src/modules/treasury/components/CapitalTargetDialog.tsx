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

/**
 * Sets the FIXED capital figure. It only changes the number the shop is measured against: no cash moves and nothing is written to the ledgers.
 * It shows what the gap will be afterwards, so the owner sees at once whether the figure and the shop now balance.
 */
export function CapitalTargetDialog({ open, current, total, initial, onClose }: {
  open: boolean; current: Piastres | null; total: Piastres; initial: Piastres | null; onClose: () => void;
}) {
  return open ? <Inner current={current} total={total} initial={initial} onClose={onClose} /> : null;
}

function Inner({ current, total, initial, onClose }: { current: Piastres | null; total: Piastres; initial: Piastres | null; onClose: () => void }) {
  const [amount, setAmount] = useState<Piastres | null>(initial);
  const [error, setError] = useState('');
  const run = useTreasuryWrite((a: Piastres) => treasuryApi.setCapitalTarget({ amount: a }), () => { toast.success('تم حفظ رأس المال'); onClose(); });
  const after = amount !== null && amount > 0 ? capitalGap(total, amount) : null;

  const submit = () => {
    if (amount === null || amount <= 0) return setError('أدخل رأس المال (أكبر من صفر)');
    if (amount === current) return setError('هذا هو رأس المال الحالي');
    run.mutate(amount);
  };

  return (
    <DialogShell
      open onOpenChange={(o) => !o && onClose()} size="md" title={current === null ? 'تحديد رأس المال' : 'تعديل رأس المال'}
      description="رقم ثابت تحدده أنت. أي فرق بينه وبين (الدرج + البضاعة) يظهر كعجز أو زيادة. لا تتحرك فلوس هنا."
      footer={<>
        <Button disabled={run.isPending} onClick={submit}>{run.isPending ? 'جارٍ الحفظ…' : 'حفظ رأس المال'}</Button>
        <Button variant="outline" onClick={onClose}>إلغاء</Button>
      </>}
    >
      <div className="space-y-4">
        <div className="flex items-center justify-between rounded-lg border border-border p-3 text-sm"><span className="text-muted">الموجود فعلياً (درج + بضاعة)</span><span className="text-lg font-extrabold">{formatEgp(total)}</span></div>
        {current !== null && <div className="flex items-center justify-between rounded-lg border border-border p-3 text-sm"><span className="text-muted">رأس المال الحالي</span><span className="text-lg font-extrabold">{formatEgp(current)}</span></div>}
        <Field label="رأس المال الجديد (ج.م)" htmlFor="ct-amount" required error={error || undefined}>
          <MoneyInput id="ct-amount" autoFocus value={amount} onChange={(v) => { setAmount(v); setError(''); }} onEnter={submit} />
        </Field>
        {after && !error && (
          <p className={`rounded-lg p-3 text-sm font-semibold ${after.balanced ? 'bg-success-soft text-success' : after.deficit > 0 ? 'bg-danger-soft text-danger' : 'bg-warning-soft text-warning'}`}>
            {after.balanced ? 'متوازن: لا عجز ولا زيادة.' : after.deficit > 0 ? `سيظهر عجز ${formatEgp(after.deficit)}.` : `ستظهر زيادة ${formatEgp(after.surplus)}.`}
          </p>
        )}
      </div>
    </DialogShell>
  );
}
