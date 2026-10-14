import type { RepairDetails } from '@shared/types/repairs';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { itemLabel } from '@/lib/itemName';
import { formatEgp } from '@/lib/money';
import { useDeleteRepair } from '../hooks/useRepairs';

/** Two independent choices (the owner's old program had the same): put parts back in stock, and reverse the money that was posted. */
export function DeleteRepairDialog({ details, open, onOpenChange, onDeleted }: {
  details: RepairDetails; open: boolean; onOpenChange: (o: boolean) => void; onDeleted: () => void;
}) {
  const { repair, items, ledger } = details;
  const hasParts = items.length > 0;
  const hasMoney = ledger.capital !== 0 || ledger.profit !== 0;
  const [restoreStock, setRestoreStock] = useState(hasParts);
  const [reverseMoney, setReverseMoney] = useState(hasMoney);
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
        <label className="flex items-start gap-3 rounded-lg border border-border p-3">
          <input type="checkbox" className="mt-1 size-4 accent-primary" checked={restoreStock} disabled={!hasParts} onChange={(e) => setRestoreStock(e.target.checked)} />
          <span>
            <strong className="block">إرجاع القطع إلى المخزون</strong>
            <span className="text-muted">{hasParts ? items.map((i) => `${itemLabel(i.itemName, i.itemBrand)} × ${i.quantity}`).join('، ') : 'لا توجد قطع على هذه العملية'}</span>
          </span>
        </label>
        <label className="flex items-start gap-3 rounded-lg border border-border p-3">
          <input type="checkbox" className="mt-1 size-4 accent-primary" checked={reverseMoney} disabled={!hasMoney} onChange={(e) => setReverseMoney(e.target.checked)} />
          <span>
            <strong className="block">عكس الأموال المحصّلة</strong>
            <span className="text-muted">{hasMoney ? `سيُخصم ${formatEgp(ledger.capital)} من رأس المال و${formatEgp(ledger.profit)} من الأرباح` : 'لم يُرحَّل أي مبلغ لرأس المال أو الأرباح'}</span>
          </span>
        </label>
        {!restoreStock && !reverseMoney && <p className="rounded-lg bg-warning-soft p-3 text-warning">بدون الخيارين يختفي السجل فقط، وتبقى القطع مخصومة من المخزون والمبالغ مسجلة كما هي.</p>}
      </div>
    </DialogShell>
  );
}
