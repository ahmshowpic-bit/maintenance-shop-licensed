import { useState } from 'react';
import { toast } from 'sonner';
import { MoneyInput } from '@/components/MoneyInput';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { Field, Input, Textarea } from '@/components/ui/input';
import { formatEgp } from '@/lib/money';
import { useCreateRepair } from '../hooks/useRepairs';
import { addPartToForm, computeTotals, emptyForm, toPayload, validateForm, type RepairFormState } from '../lib/repairForm';
import { PartPicker } from './PartPicker';
import { PartsEditor } from './PartsEditor';

export function NewRepairDialog({ open, onOpenChange, onCreated }: {
  open: boolean; onOpenChange: (o: boolean) => void; onCreated: (repairId: number) => void;
}) {
  const [form, setForm] = useState<RepairFormState>(emptyForm);
  const [showErrors, setShowErrors] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
  const create = useCreateRepair((d) => {
    toast.success(`تم إنشاء العملية ${d.repair.deviceCode}`);
    setForm(emptyForm());
    setShowErrors(false);
    setShowNotes(false);
    onOpenChange(false);
    onCreated(d.repair.id);
  });

  const set = <K extends keyof RepairFormState>(k: K, v: RepairFormState[K]) => setForm((f) => ({ ...f, [k]: v }));
  const errors = validateForm(form);
  const shown = (k: string) => (showErrors ? errors[k] : undefined);
  const t = computeTotals(form);

  const submit = () => {
    setShowErrors(true);
    if (Object.keys(errors).length) { toast.error('راجع الحقول المظلّلة بالأحمر'); return; }
    create.mutate(toPayload(form));
  };

  return (
    <DialogShell
      open={open} onOpenChange={onOpenChange} size="lg" title="عملية صيانة جديدة" description="تُسجَّل بحالة «قيد الإصلاح»، وتغيّر الحالة لاحقاً من تفاصيل العملية"
      footer={<>
        <Button onClick={submit} disabled={create.isPending}>{create.isPending ? 'جارٍ الحفظ…' : 'حفظ العملية'}</Button>
        <Button variant="outline" onClick={() => onOpenChange(false)}>إلغاء</Button>
      </>}
    >
      <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); submit(); }} noValidate>
        <section className="grid gap-4 sm:grid-cols-2" aria-label="العميل">
          <Field label="اسم العميل" htmlFor="nr-name" required error={shown('customerName')}>
            <Input id="nr-name" autoFocus aria-invalid={!!shown('customerName')} value={form.customerName} onChange={(e) => set('customerName', e.target.value)} />
          </Field>
          <Field label="رقم الهاتف" htmlFor="nr-phone" hint="لو الرقم مسجَّل سابقاً يُربط بنفس العميل تلقائياً">
            <Input id="nr-phone" dir="ltr" inputMode="tel" className="text-right" value={form.customerPhone} onChange={(e) => set('customerPhone', e.target.value)} />
          </Field>
        </section>

        <section className="grid gap-4 sm:grid-cols-2" aria-label="الجهاز">
          <Field label="موديل الجهاز" htmlFor="nr-model" hint="يُملأ تلقائياً من القطعة التي تختارها، ويمكنك تعديله">
            <Input id="nr-model" value={form.deviceModel} onChange={(e) => setForm((f) => ({ ...f, deviceModel: e.target.value, modelEdited: e.target.value.trim() !== '' }))} />
          </Field>
          <Field label="العطل" htmlFor="nr-problem">
            <Input id="nr-problem" value={form.problem} onChange={(e) => set('problem', e.target.value)} />
          </Field>
        </section>

        <section className="space-y-3" aria-label="القطع المستخدمة">
          <h3 className="text-sm font-bold text-primary">القطع المستخدمة</h3>
          <PartPicker onPick={(item) => setForm((f) => addPartToForm(f, item))} />
          <PartsEditor parts={form.parts} errors={showErrors ? errors : {}} onChange={(p) => set('parts', p)} />
        </section>

        <section className="grid gap-4 sm:grid-cols-3" aria-label="الحساب">
          <Field label="أجرة اليد (ج.م)" htmlFor="nr-labor"><MoneyInput id="nr-labor" value={form.laborCost} onChange={(v) => set('laborCost', v)} /></Field>
          <Field label="خصم للعميل (ج.م)" htmlFor="nr-discount" error={shown('discount')}><MoneyInput id="nr-discount" value={form.discount} onChange={(v) => set('discount', v)} /></Field>
          <Field label="المدفوع الآن (ج.م)" htmlFor="nr-paid" error={shown('paidNow')}><MoneyInput id="nr-paid" value={form.paidNow} onChange={(v) => set('paidNow', v)} /></Field>
        </section>

        <dl className="grid grid-cols-2 gap-3 rounded-xl bg-primary-soft/60 p-4 text-sm sm:grid-cols-4" aria-label="ملخص الحساب">
          <div><dt className="text-muted">القطع</dt><dd className="font-bold">{formatEgp(t.partsTotal)}</dd></div>
          <div><dt className="text-muted">الإجمالي النهائي</dt><dd className="text-base font-extrabold" data-testid="total">{formatEgp(t.total)}</dd></div>
          <div><dt className="text-muted">المدفوع</dt><dd className="font-bold text-success">{formatEgp(t.paidNow)}</dd></div>
          <div><dt className="text-muted">المتبقي على العميل</dt><dd className="font-extrabold text-warning" data-testid="remaining">{formatEgp(Math.max(t.remaining, 0))}</dd></div>
        </dl>

        {showNotes ? (
          <Field label="ملاحظات" htmlFor="nr-notes">
            <Textarea id="nr-notes" rows={2} autoFocus value={form.notes} onChange={(e) => set('notes', e.target.value)} />
          </Field>
        ) : (
          <button type="button" onClick={() => setShowNotes(true)} className="text-sm font-semibold text-primary hover:underline">+ إضافة ملاحظة</button>
        )}
      </form>
    </DialogShell>
  );
}
