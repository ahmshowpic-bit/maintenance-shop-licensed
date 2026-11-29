import type { RepairDetails } from '@shared/types/repairs';
import { useState } from 'react';
import { toast } from 'sonner';
import { MoneyInput } from '@/components/MoneyInput';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { Field } from '@/components/ui/input';
import { formatEgp, type Piastres } from '@/lib/money';
import { useRepairActions } from '../hooks/useRepairs';
import { addPart, problemFromPart, unitPriceOf, type PartRow } from '../lib/repairForm';
import { PartPicker } from './PartPicker';
import { PartsEditor } from './PartsEditor';
import { WarrantyPicker } from './WarrantyPicker';

/**
 * The step between «قيد الإصلاح» and «جاهز»: now the owner knows what was wrong, so he records the parts used, the labor and
 * any discount, then confirms. Three existing requests run in order (parts → pricing → status); anything already saved stays
 * saved if a later one fails, and the parts list is emptied after it is saved so a retry never adds them twice.
 */
export function ReadyDialog({ details, open, onOpenChange }: { details: RepairDetails; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { repair } = details;
  const { addParts, updatePricing, changeStatus, updateInfo } = useRepairActions(repair.id);
  const [parts, setParts] = useState<PartRow[]>([]);
  const [labor, setLabor] = useState<Piastres | null>(repair.laborCost || null);
  const [discount, setDiscount] = useState<Piastres | null>(repair.discount || null);
  const [warranty, setWarranty] = useState(repair.warrantyDays);
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);

  const l = labor ?? 0, d = discount ?? 0;
  const newParts = parts.reduce((s, p) => s + unitPriceOf(p) * p.quantity, 0);
  const partsTotal = repair.partsTotal + newParts;
  const total = partsTotal + l - d;

  const errors: Record<string, string> = {};
  for (const p of parts) {
    if (!Number.isInteger(p.quantity) || p.quantity < 1) errors[`part-${p.key}`] = 'الكمية يجب أن تكون 1 على الأقل';
    else if (p.quantity > p.available) errors[`part-${p.key}`] = `المتاح ${p.available} فقط`;
  }
  if (d > partsTotal + l) errors.discount = 'الخصم أكبر من (القطع + الأجرة)';
  else if (total < repair.paidTotal) errors.total = `الإجمالي أقل من المدفوع (${formatEgp(repair.paidTotal)}) — عدّل الدفعات أولاً`;
  const nothingEntered = parts.length === 0 && repair.partsTotal === 0 && l === 0;

  const confirm = async () => {
    setShowErrors(true);
    if (Object.keys(errors).length) { toast.error('راجع الحقول المظلّلة بالأحمر'); return; }
    setBusy(true);
    try {
      if (parts.length) {
        await addParts.mutateAsync(parts.map((p) => ({ itemId: p.itemId, quantity: p.quantity, ...(p.unitPrice !== null ? { unitPrice: p.unitPrice } : {}) })));
        setParts([]);   // saved: a retry after a later failure must not add them again
      }
      // the fault was still unknown at intake: a screen among the parts says it («شاشة»); a fault already written is never touched
      const implied = parts.map((p) => problemFromPart({ name: p.name, categoryName: p.categoryName })).find(Boolean);
      if (implied && !repair.problem?.trim()) await updateInfo.mutateAsync({ problem: implied });
      if (l !== repair.laborCost || d !== repair.discount) await updatePricing.mutateAsync({ laborCost: l, discount: d });
      if (warranty !== repair.warrantyDays) await updateInfo.mutateAsync({ warrantyDays: warranty });   // covers parts AND labor; starts at delivery
      await changeStatus.mutateAsync({ status: 'ready' });
      toast.success(`الجهاز ${repair.deviceCode} جاهز`);
      onOpenChange(false);
    } catch { /* the server's message was already shown; what did get saved is on screen */ }
    finally { setBusy(false); }
  };

  return (
    <DialogShell enterSubmits
      open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o); }} size="lg" title={`تجهيز ${repair.deviceCode}`}
      description="سجّل القطع المستخدمة وأجرة اليد، ثم أكّد أن الجهاز جاهز"
      footer={<>
        <Button onClick={() => void confirm()} disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'تأكيد: الجهاز جاهز'}</Button>
        <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>إلغاء</Button>
      </>}
    >
      <div className="space-y-6">
        <section className="space-y-3" aria-label="القطع المستخدمة">
          <h3 className="text-sm font-bold text-primary">القطع المستخدمة</h3>
          {repair.partsTotal > 0 && <p className="text-xs text-muted">على العملية قطع مسجَّلة بالفعل بقيمة {formatEgp(repair.partsTotal)} (تظهر في التفاصيل)، وما تضيفه هنا يُضاف عليها.</p>}
          <PartPicker onPick={(item) => setParts((p) => addPart(p, item))} />
          <PartsEditor parts={parts} errors={showErrors ? errors : {}} onChange={setParts} />
        </section>

        <section className="grid gap-4 sm:grid-cols-2" aria-label="الحساب">
          <Field label="أجرة اليد (ج.م)" htmlFor="rd-labor"><MoneyInput id="rd-labor" value={labor} onChange={setLabor} /></Field>
          <Field label="خصم للعميل (ج.م)" htmlFor="rd-discount" error={showErrors ? errors.discount : undefined}><MoneyInput id="rd-discount" value={discount} onChange={setDiscount} /></Field>
        </section>

        <section className="space-y-2" aria-label="الضمان">
          <h3 className="text-sm font-bold text-primary">الضمان</h3>
          <WarrantyPicker value={warranty} onChange={setWarranty} />
        </section>

        <dl className="grid grid-cols-2 gap-3 rounded-xl bg-primary-soft/60 p-4 text-sm sm:grid-cols-4" aria-label="ملخص الحساب">
          <div><dt className="text-muted">القطع</dt><dd className="font-bold">{formatEgp(partsTotal)}</dd></div>
          <div><dt className="text-muted">الإجمالي النهائي</dt><dd className="text-base font-extrabold" data-testid="ready-total">{formatEgp(Math.max(total, 0))}</dd></div>
          <div><dt className="text-muted">المدفوع</dt><dd className="font-bold text-success">{formatEgp(repair.paidTotal)}</dd></div>
          <div><dt className="text-muted">المتبقي على العميل</dt><dd className="font-extrabold text-warning">{formatEgp(Math.max(total - repair.paidTotal, 0))}</dd></div>
        </dl>
        {errors.total && <p role="alert" className="text-xs text-danger">{errors.total}</p>}
        {nothingEntered && <p className="text-xs text-muted">لم تُسجَّل قطع ولا أجرة. تقدر تؤكد الآن وتضيفها لاحقاً من التفاصيل.</p>}
      </div>
    </DialogShell>
  );
}
