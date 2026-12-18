import type { RepairDetails, RepairPayment } from '@shared/types/repairs';
import { Check, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { MoneyInput } from '@/components/MoneyInput';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { formatDateTime } from '@/lib/dates';
import { formatEgp, type Piastres } from '@/lib/money';
import { useRepairActions } from '../hooks/useRepairs';

function PaymentRow({ p, maxAmount, repairId }: { p: RepairPayment; maxAmount: Piastres; repairId: number }) {
  const { updatePayment, deletePayment } = useRepairActions(repairId);
  const [mode, setMode] = useState<'view' | 'edit' | 'confirm'>('view');
  const [amount, setAmount] = useState<Piastres | null>(p.amount);
  const [note, setNote] = useState(p.note ?? '');
  const busy = updatePayment.isPending || deletePayment.isPending;

  if (mode === 'edit') {
    const invalid = amount === null || amount < 1 || amount > maxAmount;
    return (
      <li className="space-y-2 bg-primary-soft/40 px-3 py-2.5">
        <div className="grid grid-cols-2 gap-2">
          <MoneyInput aria-label="المبلغ" value={amount} onChange={setAmount} />
          <Input aria-label="ملاحظة الدفعة" placeholder="ملاحظة" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        {amount !== null && amount > maxAmount && <p role="alert" className="text-xs text-danger">أقصى مبلغ ممكن {formatEgp(maxAmount)}</p>}
        <div className="flex gap-2">
          <Button size="sm" disabled={invalid || busy} aria-label="حفظ تعديل الدفعة"
            onClick={() => updatePayment.mutate({ paymentId: p.id, body: { amount: amount as number, note: note.trim() || null } }, { onSuccess: () => setMode('view') })}><Check size={14} />حفظ</Button>
          <Button size="sm" variant="outline" onClick={() => { setMode('view'); setAmount(p.amount); setNote(p.note ?? ''); }}>إلغاء</Button>
        </div>
      </li>
    );
  }
  return (
    <li className="flex items-center justify-between gap-2 px-3 py-2.5">
      <div className="min-w-0">
        <div className="font-bold text-success">{formatEgp(p.amount)}</div>
        <div className="truncate text-xs text-muted">{formatDateTime(p.paidAt)}{p.note ? ` · ${p.note}` : ''}</div>
      </div>
      {mode === 'confirm' ? (
        <div className="flex items-center gap-1.5">
          <span className="text-xs text-danger">حذف هذه الدفعة؟</span>
          <Button size="sm" variant="danger" disabled={busy} onClick={() => deletePayment.mutate(p.id, { onSuccess: () => setMode('view') })}>تأكيد الحذف</Button>
          <Button size="sm" variant="outline" onClick={() => setMode('view')}>تراجع</Button>
        </div>
      ) : (
        <div className="flex items-center">
          <button type="button" aria-label="تعديل الدفعة" onClick={() => setMode('edit')} className="rounded-md p-1.5 text-muted hover:bg-background hover:text-foreground"><Pencil size={15} /></button>
          <button type="button" aria-label="حذف الدفعة" onClick={() => setMode('confirm')} className="rounded-md p-1.5 text-muted hover:bg-danger-soft hover:text-danger"><Trash2 size={15} /></button>
        </div>
      )}
    </li>
  );
}

/** Nothing is charged yet (no parts, no labor, no discount): money taken at receipt is an advance, so the payments are not capped by the price. */
const unpricedAdvance = (r: { partsTotal: number; laborCost: number; discount: number }): boolean => r.partsTotal === 0 && r.laborCost === 0 && r.discount === 0;

/** The recorded payments, each editable/deletable. */
export function PaymentsList({ details }: { details: RepairDetails }) {
  const { repair, payments } = details;
  return payments.length > 0 ? (
    <ul className="divide-y divide-border rounded-lg border border-border">
      {payments.map((p) => <PaymentRow key={p.id} p={p} repairId={repair.id} maxAmount={unpricedAdvance(repair) ? Number.MAX_SAFE_INTEGER : repair.remaining + p.amount} />)}
    </ul>
  ) : <p className="rounded-lg border border-dashed border-border p-3 text-center text-sm text-muted">لا توجد دفعات بعد</p>;
}

/** Record a payment (or pay the whole balance in one tap). `compact` = no extra frame, for use inside a summary card. */
export function PaymentForm({ details, compact }: { details: RepairDetails; compact?: boolean }) {
  const { repair } = details;
  const { addPayment } = useRepairActions(repair.id);
  const [amount, setAmount] = useState<Piastres | null>(null);
  const [note, setNote] = useState('');
  const tooMuch = amount !== null && amount > repair.remaining;
  const canAdd = amount !== null && amount >= 1 && !tooMuch && !addPayment.isPending;

  if (repair.remaining <= 0) {
    // nothing was charged at all (e.g. only inspected): it is not "paid in full", there is simply nothing to pay
    if (repair.total === 0 && repair.paidTotal > 0) return <p className="rounded-lg bg-primary-soft p-3 text-center text-sm font-semibold text-primary">دُفع مقدمًا {formatEgp(repair.paidTotal)} والعملية ما تزال دون سعر. عند تحديد الأجرة أو القطع سيُحسب المتبقي</p>;
    if (repair.total === 0) return <p className="rounded-lg bg-background p-3 text-center text-sm font-semibold text-muted">لا توجد تكلفة على هذه العملية (لم تُسجَّل قطع أو أجرة)</p>;
    return <p className="rounded-lg bg-success-soft p-3 text-center text-sm font-semibold text-success">العملية مسدّدة بالكامل ✓</p>;
  }
  return (
    <div className={compact ? 'space-y-2' : 'space-y-2 rounded-lg bg-background p-3'}>
      <div className="grid grid-cols-2 gap-2">
        <Field label="مبلغ الدفعة (ج.م)" htmlFor={`pay-amount-${repair.id}`} error={tooMuch ? `المتبقي ${formatEgp(repair.remaining)} فقط` : undefined}>
          <MoneyInput id={`pay-amount-${repair.id}`} value={amount} onChange={setAmount} />
        </Field>
        <Field label="ملاحظة" htmlFor={`pay-note-${repair.id}`}>
          <Input id={`pay-note-${repair.id}`} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={!canAdd}
          onClick={() => addPayment.mutate({ amount: amount as number, note: note.trim() || null }, { onSuccess: () => { setAmount(null); setNote(''); } })}>تسجيل دفعة</Button>
        <Button size="sm" variant="soft" onClick={() => setAmount(repair.remaining)}>سداد كامل المتبقي ({formatEgp(repair.remaining)})</Button>
      </div>
    </div>
  );
}

export function PaymentsPanel({ details }: { details: RepairDetails }) {
  return (
    <section aria-label="الدفعات" className="space-y-3">
      <h3 className="text-sm font-bold text-primary">دفعات العميل</h3>
      <PaymentsList details={details} />
      <PaymentForm details={details} />
    </section>
  );
}
