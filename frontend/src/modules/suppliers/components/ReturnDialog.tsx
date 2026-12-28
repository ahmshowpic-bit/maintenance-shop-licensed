import { SUPPLIER_RETURN_REASON_LABEL, SUPPLIER_RETURN_REASONS, type SupplierReturnReason } from '@shared/types/enums';
import type { SupplierPurchaseRow, SupplierRow } from '@shared/types/parties';
import { useState } from 'react';
import { toast } from 'sonner';
import { suppliersApi } from '@/api/suppliers';
import { MoneyInput } from '@/components/MoneyInput';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { formatEgp, type Piastres } from '@/lib/money';
import { parseCount } from '@/modules/inventory/lib/itemForm';
import { useSupplierWrite } from '../hooks/useSuppliers';

/**
 * «مرتجع للمورد» — always made from the invoice LINE it came from, never from the supplier row, so the source is never guessed.
 * The quantity leaves the shelf, and the line's value comes off that supplier's balance. What can go back is what the line still
 * holds: bought − already returned.
 */
export function ReturnDialog({ supplier, purchase, onClose }: { supplier: SupplierRow; purchase: SupplierPurchaseRow | null; onClose: () => void }) {
  const [quantity, setQuantity] = useState('1');
  const [unitCost, setUnitCost] = useState<Piastres | null>(null);
  const [reason, setReason] = useState<SupplierReturnReason>('defective');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);

  const open = purchase !== null;
  const q = parseCount(quantity);
  const qty = typeof q === 'number' ? q : 0;
  const cost = unitCost ?? purchase?.unitCost ?? 0;
  const total = qty * cost;
  const returnable = purchase?.returnableQty ?? 0;

  const save = useSupplierWrite((v: { purchaseId: number; quantity: number; reason: SupplierReturnReason; note: string | null }) =>
    suppliersApi.addReturn(supplier.id, v), () => {
    toast.success(`تم تسجيل المرتجع (${formatEgp(total)}) واتخصم من رصيد ${supplier.name}`);
    setQuantity('1'); setUnitCost(null); setNote(''); setError(null); onClose();
  });

  const submit = () => {
    setError(null);
    if (!purchase) return;
    if (qty < 1) return setError('الكمية يجب أن تكون 1 أو أكثر');
    if (qty > returnable) return setError(`المتاح للمرتجع من السطر ده ${returnable} فقط`);
    save.mutate({ purchaseId: purchase.id, quantity: qty, reason, note: note.trim() || null });
  };

  return (
    <DialogShell open={open} onOpenChange={(o) => { if (!o) onClose(); }} size="md"
      title={purchase ? `مرتجع للمورد — ${purchase.itemName}` : ''}
      description="بيخرج من المخزن، وقيمته بتتخصم من رصيد المورد. المرتجع بيتعمل من سطر الفاتورة نفسها."
      footer={<><Button variant="danger" disabled={save.isPending} onClick={submit}>{save.isPending ? 'جارٍ الحفظ…' : 'تسجيل المرتجع'}</Button><Button variant="outline" onClick={onClose}>إلغاء</Button></>}>
      {purchase && (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-2 text-center text-xs">
            <div className="rounded-lg border border-border p-2"><div className="text-muted">مشتري على السطر</div><div className="text-base font-extrabold">{purchase.quantity}</div></div>
            <div className="rounded-lg border border-border p-2"><div className="text-muted">رجع قبل كده</div><div className="text-base font-extrabold">{purchase.returnedQty}</div></div>
            <div className="rounded-lg border border-border p-2"><div className="text-muted">المتاح للمرتجع</div><div className={cn('text-base font-extrabold', returnable > 0 ? 'text-primary' : 'text-danger')}>{returnable}</div></div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Field label="الكمية الراجعة *" htmlFor="ret-qty" error={qty > returnable ? `المتاح ${returnable} فقط` : undefined}>
              <Input id="ret-qty" inputMode="numeric" dir="ltr" className="text-right" value={quantity} onChange={(e) => setQuantity(e.target.value)} aria-invalid={qty > returnable} />
            </Field>
            <Field label="سعر الوحدة (ج.م)" htmlFor="ret-cost"><MoneyInput id="ret-cost" value={unitCost ?? purchase.unitCost} onChange={setUnitCost} /></Field>
          </div>

          <div>
            <div className="mb-1 text-xs font-bold text-muted">السبب</div>
            <div className="flex flex-wrap gap-2">
              {SUPPLIER_RETURN_REASONS.map((r) => (
                <button key={r} type="button" aria-pressed={reason === r} onClick={() => setReason(r)}
                  className={cn('rounded-full border px-3 py-1 text-xs font-bold', reason === r ? 'border-primary bg-primary text-white' : 'border-border bg-card hover:bg-primary-soft')}>
                  {SUPPLIER_RETURN_REASON_LABEL[r]}
                </button>
              ))}
            </div>
          </div>

          <Field label="ملاحظة" htmlFor="ret-note"><Input id="ret-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="مثال: رقم إشعار المرتجع" /></Field>

          <div className="rounded-xl bg-background p-3 text-sm">
            <div className="flex items-center justify-between"><span className="text-muted">{purchase.kind === 'part' ? 'الكمية اللي بتخرج من المخزن' : 'الكمية اللي بتخرج من الأدوات'}</span><span className="font-bold">{qty}</span></div>
            <div className="mt-1 flex items-center justify-between"><span className="text-muted">رصيد {supplier.name} بعد المرتجع</span><span className="font-bold">{formatEgp(supplier.outstanding - total)}</span></div>
            <div className="mt-1 flex items-center justify-between"><span className="text-muted">قيمة المرتجع</span><span className="font-extrabold text-primary">{formatEgp(total)}</span></div>
          </div>
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        </div>
      )}
    </DialogShell>
  );
}
