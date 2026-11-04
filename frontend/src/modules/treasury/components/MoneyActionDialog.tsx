import { useState } from 'react';
import { toast } from 'sonner';
import { treasuryApi } from '@/api/treasury';
import { MoneyInput } from '@/components/MoneyInput';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { formatEgp, type Piastres } from '@/lib/money';
import { useTreasuryWrite } from '../hooks/useTreasury';

export type MoneyAction = 'deposit' | 'withdraw' | 'adjustCapital' | 'withdrawProfit' | 'transferProfit' | 'adjustProfit';

const CFG: Record<MoneyAction, { title: string; desc: string; confirm: string; label: string; adjust: boolean; sign: 1 | -1 | 0; balanceOf: 'capital' | 'profit'; ok: string }> = {
  deposit: { title: 'إيداع في الدرج', desc: 'مبلغ يضيفه صاحب المحل إلى الدرج.', confirm: 'تأكيد الإيداع', label: 'مبلغ الإيداع (ج.م)', adjust: false, sign: 1, balanceOf: 'capital', ok: 'تم الإيداع' },
  withdraw: { title: 'سحب من الدرج', desc: 'لا يمكن سحب أكثر من رصيد الدرج.', confirm: 'تأكيد السحب', label: 'مبلغ السحب (ج.م)', adjust: false, sign: -1, balanceOf: 'capital', ok: 'تم السحب' },
  adjustCapital: { title: 'ضبط رصيد الدرج', desc: 'اكتب الرصيد الفعلي، ويُسجَّل الفرق كحركة تصحيح.', confirm: 'تأكيد الضبط', label: 'الرصيد الفعلي (ج.م)', adjust: true, sign: 0, balanceOf: 'capital', ok: 'تم ضبط الرصيد' },
  withdrawProfit: { title: 'سحب أرباح', desc: 'لا يمكن سحب أكثر من رصيد الأرباح.', confirm: 'تأكيد السحب', label: 'مبلغ السحب (ج.م)', adjust: false, sign: -1, balanceOf: 'profit', ok: 'تم سحب الأرباح' },
  transferProfit: { title: 'تحويل أرباح إلى الدرج', desc: 'يُخصم من الأرباح ويُضاف للدرج في عملية واحدة.', confirm: 'تأكيد التحويل', label: 'المبلغ المحوَّل (ج.م)', adjust: false, sign: -1, balanceOf: 'profit', ok: 'تم التحويل إلى الدرج' },
  adjustProfit: { title: 'ضبط رصيد الأرباح', desc: 'اكتب الرصيد الفعلي، ويُسجَّل الفرق كحركة تصحيح.', confirm: 'تأكيد الضبط', label: 'الرصيد الفعلي (ج.م)', adjust: true, sign: 0, balanceOf: 'profit', ok: 'تم ضبط الرصيد' },
};

const call = (a: MoneyAction, amount: Piastres, note: string | null) => {
  switch (a) {
    case 'deposit': return treasuryApi.deposit({ amount, note });
    case 'withdraw': return treasuryApi.withdrawCapital({ amount, note });
    case 'adjustCapital': return treasuryApi.adjustCapital({ newBalance: amount, note });
    case 'withdrawProfit': return treasuryApi.withdrawProfit({ amount, note });
    case 'transferProfit': return treasuryApi.transferProfit({ amount, note });
    case 'adjustProfit': return treasuryApi.adjustProfit({ newBalance: amount, note });
  }
};

/** One dialog for every manual money movement. It shows the balance before and after so nothing is a surprise. */
/** `initialAmount` pre-fills the amount (e.g. the deficit when the owner settles it by a deposit); he can still change it. */
export function MoneyActionDialog({ action, balance, onClose, initialAmount = null }: { action: MoneyAction | null; balance: Piastres; onClose: () => void; initialAmount?: Piastres | null }) {
  return action ? <Inner key={action} action={action} balance={balance} onClose={onClose} initialAmount={initialAmount} /> : null;
}

function Inner({ action, balance, onClose, initialAmount }: { action: MoneyAction; balance: Piastres; onClose: () => void; initialAmount: Piastres | null }) {
  const c = CFG[action];
  const [amount, setAmount] = useState<Piastres | null>(initialAmount);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);   // a balance correction needs a second, explicit click

  const run = useTreasuryWrite((a: Piastres) => call(action, a, note.trim() || null), () => { toast.success(c.ok); onClose(); });
  const after = amount === null ? null : c.adjust ? amount : balance + c.sign * amount;

  const submit = () => {
    if (amount === null) return setError('أدخل المبلغ');
    if (!c.adjust && amount <= 0) return setError('المبلغ يجب أن يكون أكبر من صفر');
    if (c.sign === -1 && amount > balance) return setError(`المبلغ أكبر من الرصيد المتاح (${formatEgp(Math.max(balance, 0))})`);
    if (c.adjust && amount === balance) return setError('الرصيد الجديد مساوٍ للرصيد الحالي');
    if (c.adjust && !confirming) { setConfirming(true); return; }
    run.mutate(amount);
  };
  const diff = amount === null ? 0 : amount - balance;

  return (
    <DialogShell
      open onOpenChange={(o) => !o && onClose()} size="md" title={c.title} description={c.desc}
      footer={<>
        <Button variant={action === 'withdraw' || action === 'withdrawProfit' || confirming ? 'danger' : 'primary'} disabled={run.isPending} onClick={submit}>{run.isPending ? 'جارٍ الحفظ…' : confirming ? 'نعم، اضبط الرصيد' : c.confirm}</Button>
        <Button variant="outline" onClick={onClose}>إلغاء</Button>
      </>}
    >
      <div className="space-y-4">
        <div className="flex items-center justify-between rounded-lg border border-border p-3 text-sm"><span className="text-muted">الرصيد الحالي</span><span className="text-lg font-extrabold">{formatEgp(balance)}</span></div>
        <Field label={c.label} htmlFor="ma-amount" required error={error || undefined}>
          <MoneyInput id="ma-amount" autoFocus value={amount} onChange={(v) => { setAmount(v); setError(''); setConfirming(false); }} />
        </Field>
        <Field label="ملاحظة" htmlFor="ma-note"><Input id="ma-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="اختياري" /></Field>
        {confirming && !error && (
          <p role="alert" className="rounded-lg bg-warning-soft p-3 text-sm font-semibold text-warning">
            سيُسجَّل {diff > 0 ? 'فرق بالزيادة' : 'فرق بالنقص'} قدره {formatEgp(Math.abs(diff))} كحركة تصحيح في السجل، ولا يمكن حذفها. هل أنت متأكد؟
          </p>
        )}
        {after !== null && !error && (
          <p className="rounded-lg bg-primary-soft p-3 text-sm font-semibold text-primary">الرصيد بعد العملية: {formatEgp(after)}</p>
        )}
      </div>
    </DialogShell>
  );
}
