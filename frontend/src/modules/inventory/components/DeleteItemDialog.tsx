import type { InventoryItem } from '@shared/types/inventory';
import { toast } from 'sonner';
import { inventoryApi } from '@/api/inventory';
import { itemLabel } from '@/lib/itemName';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { useInventoryWrite } from '../hooks/useInventory';

export function DeleteItemDialog({ item, onClose }: { item: InventoryItem | null; onClose: () => void }) {
  const del = useInventoryWrite((id: number) => inventoryApi.remove(id), () => { toast.success('تم حذف الصنف'); onClose(); });
  return (
    <DialogShell
      open={item !== null} onOpenChange={(o) => !o && onClose()} size="md" title="حذف صنف" description="الصنف يختفي من القوائم، وتبقى سجلات الصيانة القديمة التي استخدمته كما هي."
      footer={<>
        <Button variant="danger" disabled={del.isPending || !item} onClick={() => item && del.mutate(item.id)}>{del.isPending ? 'جارٍ الحذف…' : 'حذف'}</Button>
        <Button variant="outline" onClick={onClose}>إلغاء</Button>
      </>}
    >
      {item && (
        <p className="text-sm">
          هل تريد حذف <strong>{itemLabel(item.name, item.brand)}</strong>؟
          {item.quantity > 0 && <span className="mt-2 block rounded-lg bg-warning-soft p-3 text-warning">يوجد منه {item.quantity} قطعة في المخزون، ستخرج من الحساب بعد الحذف.</span>}
        </p>
      )}
    </DialogShell>
  );
}
