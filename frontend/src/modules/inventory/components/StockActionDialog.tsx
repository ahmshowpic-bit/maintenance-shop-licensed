import type { InventoryItem } from '@shared/types/inventory';
import { useState } from 'react';
import { toast } from 'sonner';
import { inventoryApi } from '@/api/inventory';
import { itemLabel } from '@/lib/itemName';
import { MoneyInput } from '@/components/MoneyInput';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { formatEgp, type Piastres } from '@/lib/money';
import { useInventoryWrite } from '../hooks/useInventory';
import { parseCount } from '../lib/itemForm';

export type StockMode = 'adjust' | 'purchase';

/** "adjust" = stocktaking (type the REAL quantity, the difference is booked) · "purchase" = bought from capital (no supplier). */
export function StockActionDialog({ mode, item, onClose }: { mode: StockMode | null; item: InventoryItem | null; onClose: () => void }) {
  return mode && item ? <Inner key={`${mode}-${item.id}`} mode={mode} item={item} onClose={onClose} /> : null;
}

function Inner({ mode, item, onClose }: { mode: StockMode; item: InventoryItem; onClose: () => void }) {
  const [qtyText, setQtyText] = useState(mode === 'adjust' ? String(item.quantity) : '');
  const [cost, setCost] = useState<Piastres | null>(item.purchasePrice || null);
  const [updatePrice, setUpdatePrice] = useState(true);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');

  const qty = parseCount(qtyText);
  const done = (msg: string) => { toast.success(msg); onClose(); };
  const adjust = useInventoryWrite((v: { newQuantity: number }) => inventoryApi.adjust(item.id, { newQuantity: v.newQuantity, note: note.trim() || null }), (r) => done(`تم ضبط كمية «${r.name}» على ${r.quantity}`));
  const buy = useInventoryWrite((v: { quantity: number; unitCost: Piastres }) => inventoryApi.purchase(item.id, { ...v, updatePurchasePrice: updatePrice, note: note.trim() || null }), (r, v) => done(`تم شراء ${v.quantity} من «${r.name}» وخُصم ${formatEgp(v.quantity * v.unitCost)} من رأس المال`));
  const pending = adjust.isPending || buy.isPending;

  const diff = mode === 'adjust' && typeof qty === 'number' ? qty - item.quantity : 0;
  const total = mode === 'purchase' && typeof qty === 'number' && cost !== null ? qty * cost : null;

  const submit = () => {
    if (typeof qty !== 'number') return setError('أدخل كمية صحيحة');
    if (mode === 'adjust') {
      if (qty === item.quantity) return setError('الكمية الجديدة مساوية للحالية');
      return adjust.mutate({ newQuantity: qty });
    }
    if (qty < 1) return setError('الكمية يجب أن تكون 1 أو أكثر');
    if (cost === null) return setError('أدخل سعر الوحدة');
    buy.mutate({ quantity: qty, unitCost: cost });
  };

  return (
    <DialogShell
      open onOpenChange={(o) => !o && onClose()} size="md"
      title={mode === 'adjust' ? `جرد: ${itemLabel(item.name, item.brand)}` : `شراء من رأس المال: ${itemLabel(item.name, item.brand)}`}
      description={mode === 'adjust' ? `الكمية المسجلة الآن ${item.quantity}. اكتب الكمية الفعلية الموجودة.` : 'شراء مباشر بدون مورد: يزيد المخزون ويخصم من رأس المال.'}
      footer={<>
        <Button disabled={pending} onClick={submit}>{pending ? 'جارٍ الحفظ…' : mode === 'adjust' ? 'حفظ الجرد' : 'تسجيل الشراء'}</Button>
        <Button variant="outline" onClick={onClose}>إلغاء</Button>
      </>}
    >
      <div className="space-y-4">
        <Field label={mode === 'adjust' ? 'الكمية الفعلية' : 'الكمية المشتراة'} htmlFor="sa-qty" required error={error || undefined}>
          <Input id="sa-qty" autoFocus inputMode="numeric" dir="ltr" className="text-right" value={qtyText} onChange={(e) => { setQtyText(e.target.value); setError(''); }} />
        </Field>
        {mode === 'adjust' && diff !== 0 && (
          <p className={`rounded-lg p-3 text-sm ${diff > 0 ? 'bg-success-soft text-success' : 'bg-warning-soft text-warning'}`}>
            {diff > 0 ? `سيُضاف ${diff} قطعة` : `سيُخصم ${-diff} قطعة`} كتسوية جرد.
          </p>
        )}
        {mode === 'purchase' && (
          <>
            <Field label="سعر الوحدة (ج.م)" htmlFor="sa-cost" required><MoneyInput id="sa-cost" value={cost} onChange={setCost} /></Field>
            {total !== null && <p className="rounded-lg bg-primary-soft p-3 text-sm font-semibold text-primary">الإجمالي {formatEgp(total)} سيُخصم من رأس المال.</p>}
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="size-4 accent-primary" checked={updatePrice} onChange={(e) => setUpdatePrice(e.target.checked)} />
              تحديث سعر الجملة للصنف بهذا السعر
            </label>
          </>
        )}
        <Field label="ملاحظة" htmlFor="sa-note"><Input id="sa-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder={mode === 'adjust' ? 'سبب الفرق (اختياري)' : 'اشتريت من… (اختياري)'} /></Field>
      </div>
    </DialogShell>
  );
}
