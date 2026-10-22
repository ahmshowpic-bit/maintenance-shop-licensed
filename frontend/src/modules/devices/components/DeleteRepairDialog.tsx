import type { RepairDetails } from '@shared/types/repairs';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { cn } from '@/lib/cn';
import { itemLabel } from '@/lib/itemName';
import { formatEgp } from '@/lib/money';
import { useDeleteRepair } from '../hooks/useRepairs';

/** What stays untouched if the owner skips a choice — said only about choices that exist (no parts → nothing to say about stock). null = nothing to warn about. */
export function skippedWarning(hasParts: boolean, restoreStock: boolean, hasMoney: boolean, reverseMoney: boolean): string | null {
  const stock = hasParts && !restoreStock;
  const money = hasMoney && !reverseMoney;
  if (stock && money) return 'بدون الخيارين يختفي السجل فقط، وتبقى القطع مخصومة من المخزون والمبالغ مسجلة كما هي.';
  if (stock) return 'من غير إرجاع القطع، تبقى مخصومة من المخزون.';
  if (money) return 'من غير عكس الأموال، تبقى المبالغ مسجّلة في رأس المال والأرباح كما هي.';
  return null;
}

const row = 'flex items-start gap-3 rounded-lg border border-border p-3';
/** A choice that does not apply to this repair: clearly dimmed, so it reads as "nothing to do here" and not as broken. */
const off = 'cursor-not-allowed bg-background opacity-60';

/** Two independent choices (the owner's old program had the same): put parts back in stock, and reverse the money that was posted. */
export function DeleteRepairDialog({ details, open, onOpenChange, onDeleted }: {
  details: RepairDetails; open: boolean; onOpenChange: (o: boolean) => void; onDeleted: () => void;
}) {
  const { repair, items, ledger } = details;
  const hasParts = items.length > 0;
  const hasMoney = ledger.capital !== 0 || ledger.profit !== 0;
  const [restoreStock, setRestoreStock] = useState(hasParts);
  const [reverseMoney, setReverseMoney] = useState(hasMoney);
  const warning = skippedWarning(hasParts, restoreStock, hasMoney, reverseMoney);
  const del = useDeleteRepair(() => { toast.success(`تم حذف العملية ${repair.deviceCode}`); onOpenChange(false); onDeleted(); });

  return (
    <DialogShell
      open={open} onOpenChange={onOpenChange} size="md" title={`حذف العملية ${repair.deviceCode}`} description="لا يمكن التراجع عن الحذف. اختر ما يحدث للمخزون والمال:"
      footer={<>
        <Button variant="danger" disabled={del.isPending} onClick={() => del.mutate({ id: repair.id, restoreStock, reverseMoney })}>{del.isPending ? 'جارٍ الحذف…' : 'حذف نهائياً'}</Button>
        <Button variant="outline" onClick={() => onOpenChange(false)}>إلغاء</Button>
      </>}
    >
      <div className="space-y-4 text-sm">
        <label className={cn(row, !hasParts && off)}>
          <input type="checkbox" className="mt-1 size-4 accent-primary" checked={restoreStock} disabled={!hasParts} onChange={(e) => setRestoreStock(e.target.checked)} />
          <span>
            <strong className="block">إرجاع القطع إلى المخزون</strong>
            <span className="text-muted">{hasParts ? items.map((i) => `${itemLabel(i.itemName, i.itemBrand)} × ${i.quantity}`).join('، ') : 'مفيش قطع على العملية دي'}</span>
          </span>
        </label>
        <label className={cn(row, !hasMoney && off)}>
          <input type="checkbox" className="mt-1 size-4 accent-primary" checked={reverseMoney} disabled={!hasMoney} onChange={(e) => setReverseMoney(e.target.checked)} />
          <span>
            <strong className="block">عكس الأموال المحصّلة</strong>
            <span className="text-muted">{hasMoney ? `سيُخصم ${formatEgp(ledger.capital)} من رأس المال و${formatEgp(ledger.profit)} من الأرباح` : 'مفيش فلوس اتحصّلت على العملية دي، فمفيش حاجة تتعكس'}</span>
          </span>
        </label>
        {warning && <p className="rounded-lg bg-warning-soft p-3 text-warning">{warning}</p>}
      </div>
    </DialogShell>
  );
}
