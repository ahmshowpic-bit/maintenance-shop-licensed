import type { RepairDetails } from '@shared/types/repairs';
import { useState } from 'react';
import { toast } from 'sonner';
import { MoneyInput } from '@/components/MoneyInput';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { formatEgp, type Piastres } from '@/lib/money';
import { useRepairActions } from '../hooks/useRepairs';

export const FAILED_REASONS = ['قطعة غير متوفرة', 'العطل أكبر من الإصلاح', 'العميل رفض السعر', 'أخرى'] as const;

/** The line written to the repair's status history: why the device went back without being repaired. */
export const failedNote = (reason: string, extra: string): string => `تعذّر الإصلاح — ${reason}${extra.trim() ? ` — ${extra.trim()}` : ''}`;

/**
 * A device that could not be repaired goes back to its owner. Nothing new in the database: it is an ordinary delivery whose
 * reason is kept in the status history. Three existing requests run in order (pricing → parts back to stock → delivered);
 * whatever was already saved stays saved if a later one fails, and a retry carries on from there. The final total is checked
 * first, so the server never has to refuse a deposit the customer already paid.
 */
export function FailedRepairDialog({ details, open, onOpenChange }: { details: RepairDetails; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { repair, items } = details;
  const { updatePricing, removePart, changeStatus } = useRepairActions(repair.id);
  const [reason, setReason] = useState<string | null>(null);
  const [extra, setExtra] = useState('');
  const [fee, setFee] = useState<Piastres | null>(null);
  const [restore, setRestore] = useState(true);
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);

  const f = fee ?? 0;
  const hasParts = items.length > 0;
  const giveBack = hasParts && restore;
  const partsAfter = giveBack ? 0 : repair.partsTotal;
  const discountAfter = giveBack ? 0 : Math.min(repair.discount, repair.partsTotal + f);
  const total = partsAfter + f - discountAfter;
  const remaining = Math.max(total - repair.paidTotal, 0);

  const errors: Record<string, string> = {};
  if (!reason) errors.reason = 'اختر سبب تعذّر الإصلاح';
  if (total < repair.paidTotal) errors.fee = `العميل دفع ${formatEgp(repair.paidTotal)} مقدماً. اجعل أجرة الكشف ${formatEgp(repair.paidTotal - partsAfter + discountAfter)} على الأقل، أو عدّل الدفعات من التفاصيل أولاً`;

  const confirm = async () => {
    setShowErrors(true);
    if (Object.keys(errors).length) { toast.error('راجع الحقول المميزة بالأحمر.'); return; }
    setBusy(true);
    try {
      if (f !== repair.laborCost || discountAfter !== repair.discount) await updatePricing.mutateAsync({ laborCost: f, discount: discountAfter });
      if (giveBack) for (const line of items) await removePart.mutateAsync({ lineId: line.id, restoreStock: true });
      await changeStatus.mutateAsync({ status: 'delivered', note: failedNote(reason ?? '', extra) });
      toast.success(`سُلّم الجهاز ${repair.deviceCode} للعميل من غير إصلاح`);
      onOpenChange(false);
    } catch { /* the server's message was already shown; what did get saved is on screen */ }
    finally { setBusy(false); }
  };

  return (
    <DialogShell
      open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o); }} size="md" title={`تعذّر إصلاح ${repair.deviceCode}`}
      description="سيُعاد الجهاز إلى العميل دون إصلاح، وسيُسجل السبب في سجل الحالات"
      footer={<>
        <Button onClick={() => void confirm()} disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'تسليم الجهاز للعميل من غير إصلاح'}</Button>
        <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>إلغاء</Button>
      </>}
    >
      <div className="space-y-5">
        <section className="space-y-2" aria-label="السبب">
          <h3 className="text-sm font-bold text-primary">السبب <span className="text-danger">*</span></h3>
          <div className="flex flex-wrap gap-2">
            {FAILED_REASONS.map((r) => (
              <button key={r} type="button" aria-pressed={reason === r} onClick={() => setReason(r)}
                className={cn('rounded-full border px-3 py-1.5 text-sm font-semibold transition-colors', reason === r ? 'border-primary bg-primary-soft text-primary' : 'border-border bg-card hover:border-primary/60')}>{r}</button>
            ))}
          </div>
          {showErrors && errors.reason && <p role="alert" className="text-xs text-danger">{errors.reason}</p>}
          <Field label="تفاصيل (اختياري)" htmlFor="fr-extra"><Input id="fr-extra" maxLength={150} value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="مثال: اللوحة محروقة" /></Field>
        </section>

        {hasParts && (
          <label className="flex cursor-pointer items-start gap-2.5 rounded-xl bg-background p-3 text-sm">
            <input type="checkbox" className="mt-0.5 size-4" checked={restore} onChange={(e) => setRestore(e.target.checked)} />
            <span>
              <span className="font-semibold">رجّع القطع المسجّلة للمخزن ({items.length})</span>
              <span className="block text-xs text-muted">لأنها لم تُستخدم فعلًا. إذا أزلت العلامة، تبقى القطع محسوبة على العميل بقيمة {formatEgp(repair.partsTotal)}.</span>
            </span>
          </label>
        )}

        <Field label="أجرة كشف (اختياري، ج.م)" htmlFor="fr-fee" error={showErrors ? errors.fee : undefined} hint="اتركها فارغة إذا لم توجد أجرة">
          <MoneyInput id="fr-fee" value={fee} onChange={setFee} />
        </Field>

        <dl className="grid grid-cols-3 gap-3 rounded-xl bg-primary-soft/60 p-4 text-sm" aria-label="ملخص الحساب">
          <div><dt className="text-muted">الإجمالي</dt><dd className="font-extrabold" data-testid="failed-total">{formatEgp(Math.max(total, 0))}</dd></div>
          <div><dt className="text-muted">المدفوع</dt><dd className="font-bold text-success">{formatEgp(repair.paidTotal)}</dd></div>
          <div><dt className="text-muted">المتبقي على العميل</dt><dd className="font-extrabold text-warning">{formatEgp(remaining)}</dd></div>
        </dl>
        {errors.fee && !showErrors && <p role="alert" className="text-xs text-danger">{errors.fee}</p>}
      </div>
    </DialogShell>
  );
}
