import type { SupplierRow } from '@shared/types/parties';
import { X } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { suppliersApi } from '@/api/suppliers';
import { MoneyInput } from '@/components/MoneyInput';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { formatEgp } from '@/lib/money';
import { emptyPurchaseForm, purchaseTotal, toPurchaseBody, validatePurchase, type PurchaseErrors, type PurchaseFormState } from '../lib/purchaseForm';
import { useSupplierWrite } from '../hooks/useSuppliers';
import { ItemSearchBox } from './ItemSearchBox';

/** An invoice line. It is booked for its full value (a debt); "paid now" leaves capital at once. Picking an inventory item receives the stock. */
export function PurchaseDialog({ supplier, onClose }: { supplier: SupplierRow | null; onClose: () => void }) {
  return supplier ? <Inner key={supplier.id} supplier={supplier} onClose={onClose} /> : null;
}

function Inner({ supplier, onClose }: { supplier: SupplierRow; onClose: () => void }) {
  const [f, setF] = useState<PurchaseFormState>(emptyPurchaseForm);
  const [errors, setErrors] = useState<PurchaseErrors>({});
  const set = <K extends keyof PurchaseFormState>(k: K, v: PurchaseFormState[K]) => setF((p) => ({ ...p, [k]: v }));
  const total = purchaseTotal(f);

  const save = useSupplierWrite((body: ReturnType<typeof toPurchaseBody>) => suppliersApi.addPurchase(supplier.id, body), (r) => {
    toast.success(`تمت إضافة الفاتورة (${formatEgp(r.purchase.totalCost)})${r.payment ? ' وخُصم المدفوع من الدرج' : ' على الحساب'}`);
    onClose();
  });
  const submit = () => {
    const e = validatePurchase(f);
    setErrors(e);
    if (Object.keys(e).length === 0) save.mutate(toPurchaseBody(f));
  };

  return (
    <DialogShell enterSubmits
      open onOpenChange={(o) => !o && onClose()} size="lg" title={`فاتورة شراء من ${supplier.name}`} description="تُسجَّل بقيمتها كاملة كمديونية، وما تدفعه الآن يخرج من الدرج."
      footer={<>
        <Button disabled={save.isPending} onClick={submit}>{save.isPending ? 'جارٍ الحفظ…' : 'تسجيل الفاتورة'}</Button>
        <Button variant="outline" onClick={onClose}>إلغاء</Button>
      </>}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="الصنف" htmlFor="pu-item" required error={errors.itemName} className="sm:col-span-2" hint="الصنف من المخزون تدخل كميته المخزون تلقائياً. الصنف غير المسجل يُسجَّل بالاسم فقط.">
          {f.itemId !== null ? (
            <div className="flex items-center justify-between rounded-lg border border-border bg-primary-soft/40 px-3 py-2">
              <span className="font-semibold">{f.itemName}</span>
              <Button size="icon" variant="ghost" aria-label="إلغاء اختيار الصنف" onClick={() => setF((p) => ({ ...p, itemId: null, itemName: '' }))}><X size={16} /></Button>
            </div>
          ) : (
            <div className="space-y-2">
              <ItemSearchBox id="pu-item" invalid={!!errors.itemName} onPick={(it) => setF((p) => ({ ...p, itemId: it.id, itemName: it.name, unitCost: p.unitCost ?? null }))} />
              <Input aria-label="اسم صنف غير مسجل بالمخزون" placeholder="أو اكتب اسم صنف غير مسجل بالمخزون" value={f.itemName} onChange={(e) => set('itemName', e.target.value)} />
            </div>
          )}
        </Field>
        <Field label="الكمية" htmlFor="pu-qty" required error={errors.quantity}>
          <Input id="pu-qty" inputMode="numeric" dir="ltr" className="text-right" value={f.quantity} onChange={(e) => set('quantity', e.target.value)} />
        </Field>
        <Field label="سعر الوحدة (ج.م)" htmlFor="pu-cost" required error={errors.unitCost}><MoneyInput id="pu-cost" value={f.unitCost} onChange={(v) => set('unitCost', v)} /></Field>
        <div className="rounded-lg bg-primary-soft p-3 text-sm font-semibold text-primary sm:col-span-2">
          إجمالي الفاتورة: {total === null ? '—' : formatEgp(total)}
        </div>
        <Field label="المدفوع الآن (ج.م)" htmlFor="pu-paid" error={errors.paidNow} hint="اتركه فارغاً لو الفاتورة كلها آجلة">
          <div className="flex gap-2">
            <MoneyInput id="pu-paid" value={f.paidNow} onChange={(v) => set('paidNow', v)} />
            <Button variant="outline" disabled={total === null} onClick={() => set('paidNow', total)}>الكل</Button>
          </div>
        </Field>
        <Field label="ملاحظة" htmlFor="pu-note"><Input id="pu-note" value={f.note} onChange={(e) => set('note', e.target.value)} /></Field>
      </div>
    </DialogShell>
  );
}
