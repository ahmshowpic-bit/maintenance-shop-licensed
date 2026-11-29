import type { InventoryItem } from '@shared/types/inventory';
import { useState } from 'react';
import { toast } from 'sonner';
import { inventoryApi } from '@/api/inventory';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { useInventoryWrite } from '../hooks/useInventory';
import { parseCount } from '../lib/itemForm';

/** Stocktaking: type the REAL quantity on the shelf; the difference is booked as an adjustment movement. */
export function AdjustStockDialog({ item, onClose }: { item: InventoryItem | null; onClose: () => void }) {
  return item ? <Inner key={item.id} item={item} onClose={onClose} /> : null;
}

function Inner({ item, onClose }: { item: InventoryItem; onClose: () => void }) {
  const [qtyText, setQtyText] = useState(String(item.quantity));
  const [note, setNote] = useState('');
  const [error, setError] = useState('');

  const qty = parseCount(qtyText);
  const adjust = useInventoryWrite(
    (v: { newQuantity: number }) => inventoryApi.adjust(item.id, { newQuantity: v.newQuantity, note: note.trim() || null }),
    (r) => { toast.success(`تم ضبط كمية «${r.name}» على ${r.quantity}`); onClose(); },
  );
  const diff = typeof qty === 'number' ? qty - item.quantity : 0;

  const submit = () => {
    if (typeof qty !== 'number') return setError('أدخل كمية صحيحة');
    if (qty === item.quantity) return setError('الكمية الجديدة مساوية للحالية');
    adjust.mutate({ newQuantity: qty });
  };

  return (
    <DialogShell enterSubmits
      open onOpenChange={(o) => !o && onClose()} size="md" title={`جرد: ${item.name}`}
      description={`الكمية المسجلة الآن ${item.quantity}. اكتب الكمية الفعلية الموجودة.`}
      footer={<>
        <Button disabled={adjust.isPending} onClick={submit}>{adjust.isPending ? 'جارٍ الحفظ…' : 'حفظ الجرد'}</Button>
        <Button variant="outline" onClick={onClose}>إلغاء</Button>
      </>}
    >
      <div className="space-y-4">
        <Field label="الكمية الفعلية" htmlFor="sa-qty" required error={error || undefined}>
          <Input id="sa-qty" autoFocus inputMode="numeric" dir="ltr" className="text-right" value={qtyText} onChange={(e) => { setQtyText(e.target.value); setError(''); }} />
        </Field>
        {diff !== 0 && (
          <p className={`rounded-lg p-3 text-sm ${diff > 0 ? 'bg-success-soft text-success' : 'bg-warning-soft text-warning'}`}>
            {diff > 0 ? `سيُضاف ${diff} قطعة` : `سيُخصم ${-diff} قطعة`} كتسوية جرد.
          </p>
        )}
        <Field label="ملاحظة" htmlFor="sa-note"><Input id="sa-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="سبب الفرق (اختياري)" /></Field>
      </div>
    </DialogShell>
  );
}
