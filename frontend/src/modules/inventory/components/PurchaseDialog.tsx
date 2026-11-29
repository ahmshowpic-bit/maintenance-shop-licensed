import type { InventoryItem } from '@shared/types/inventory';
import type { SupplierRow } from '@shared/types/parties';
import { useState } from 'react';
import { toast } from 'sonner';
import { inventoryApi } from '@/api/inventory';
import { MoneyInput } from '@/components/MoneyInput';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { formatEgp, type Piastres } from '@/lib/money';
import { useSupplierList } from '@/modules/suppliers/hooks/useSuppliers';
import { useInventoryWrite } from '../hooks/useInventory';
import { parseCount } from '../lib/itemForm';

type Source = 'capital' | 'supplier';

/**
 * One place for every way of getting a part: bought straight from capital (no supplier), or on a supplier invoice
 * (the invoice dialog opens with this item already on the first line, and more items can be added to it).
 */
export function PurchaseDialog({ item, installAfter, onClose, onPickSupplier, onBought }: {
  item: InventoryItem | null; installAfter: boolean; onClose: () => void;
  onPickSupplier: (supplier: SupplierRow, item: InventoryItem) => void;
  /** after a purchase from capital: the item as it is NOW and how many were bought */
  onBought: (item: InventoryItem, quantity: number) => void;
}) {
  return item ? <Inner key={item.id} item={item} installAfter={installAfter} onClose={onClose} onPickSupplier={onPickSupplier} onBought={onBought} /> : null;
}

function Inner({ item, installAfter, onClose, onPickSupplier, onBought }: {
  item: InventoryItem; installAfter: boolean; onClose: () => void;
  onPickSupplier: (supplier: SupplierRow, item: InventoryItem) => void; onBought: (item: InventoryItem, quantity: number) => void;
}) {
  const [source, setSource] = useState<Source>('capital');
  const [qtyText, setQtyText] = useState(installAfter ? '1' : '');
  const [cost, setCost] = useState<Piastres | null>(item.purchasePrice || null);
  const [updatePrice, setUpdatePrice] = useState(true);
  const [note, setNote] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [error, setError] = useState('');

  const suppliers = useSupplierList({});
  const rows = suppliers.data ?? [];
  const qty = parseCount(qtyText);
  const total = typeof qty === 'number' && cost !== null ? qty * cost : null;

  const buy = useInventoryWrite(
    (v: { quantity: number; unitCost: Piastres }) => inventoryApi.purchase(item.id, { ...v, updatePurchasePrice: updatePrice, note: note.trim() || null }),
    (r, v) => { toast.success(`تم شراء ${v.quantity} من «${r.name}» وخُصم ${formatEgp(v.quantity * v.unitCost)} من الدرج`); onBought(r, v.quantity); },
  );

  const submit = () => {
    if (source === 'supplier') {
      const s = rows.find((x) => String(x.id) === supplierId);
      if (!s) return setError('اختر المورد');
      return onPickSupplier(s, item);
    }
    if (typeof qty !== 'number') return setError('أدخل كمية صحيحة');
    if (qty < 1) return setError('الكمية يجب أن تكون 1 أو أكثر');
    if (cost === null) return setError('أدخل سعر الوحدة');
    buy.mutate({ quantity: qty, unitCost: cost });
  };

  const tab = (s: Source, label: string) => (
    <button
      type="button" aria-pressed={source === s} onClick={() => { setSource(s); setError(''); }}
      className={cn('flex-1 rounded-lg border px-3 py-2 text-sm font-bold', source === s ? 'border-primary bg-primary text-white' : 'border-border bg-card text-muted hover:text-foreground')}
    >{label}</button>
  );

  return (
    <DialogShell enterSubmits
      open onOpenChange={(o) => !o && onClose()} size="md" title={`${installAfter ? 'شراء وتركيب' : 'شراء'}: ${item.name}`}
      description={installAfter ? 'القطعة نافدة. اشتريها وسنضيفها لعملية الصيانة تلقائياً.' : `الكمية الحالية ${item.quantity}`}
      footer={<>
        <Button disabled={buy.isPending} onClick={submit}>
          {buy.isPending ? 'جارٍ الحفظ…' : source === 'supplier' ? 'متابعة لفاتورة المورد' : installAfter ? 'اشترِ وأضِف للصيانة' : 'تسجيل الشراء'}
        </Button>
        <Button variant="outline" onClick={onClose}>إلغاء</Button>
      </>}
    >
      <div className="space-y-4">
        <div className="flex gap-2" role="group" aria-label="مصدر الشراء">{tab('capital', 'من الدرج')}{tab('supplier', 'من مورد')}</div>

        {source === 'capital' ? (
          <>
            <Field label="الكمية المشتراة" htmlFor="pu-qty" required error={error || undefined}>
              <Input id="pu-qty" autoFocus inputMode="numeric" dir="ltr" className="text-right" value={qtyText} onChange={(e) => { setQtyText(e.target.value); setError(''); }} />
            </Field>
            <Field label="سعر الوحدة (ج.م)" htmlFor="pu-cost" required><MoneyInput id="pu-cost" value={cost} onChange={setCost} /></Field>
            {total !== null && <p className="rounded-lg bg-primary-soft p-3 text-sm font-semibold text-primary">الإجمالي {formatEgp(total)} سيُخصم من الدرج.</p>}
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="size-4 accent-primary" checked={updatePrice} onChange={(e) => setUpdatePrice(e.target.checked)} />
              تحديث سعر الجملة للصنف بهذا السعر
            </label>
            <Field label="ملاحظة" htmlFor="pu-note"><Input id="pu-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="اشتريت من… (اختياري)" /></Field>
          </>
        ) : (
          <>
            <Field label="المورد" htmlFor="pu-sup" required error={error || undefined}>
              <Select id="pu-sup" value={supplierId} onChange={(e) => { setSupplierId(e.target.value); setError(''); }}>
                <option value="">اختر المورد…</option>
                {rows.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </Select>
            </Field>
            {suppliers.isSuccess && rows.length === 0 && <p className="text-sm text-muted">لا يوجد موردون بعد. أضف مورداً من قسم «الموردين» أولاً.</p>}
            <p className="text-sm text-muted">ستفتح فاتورة المورد وفيها «{item.name}»، وتقدر تضيف أصنافاً أخرى عليها قبل الحفظ.</p>
          </>
        )}
      </div>
    </DialogShell>
  );
}
