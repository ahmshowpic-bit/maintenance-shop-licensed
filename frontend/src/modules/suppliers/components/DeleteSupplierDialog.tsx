import type { SupplierRow } from '@shared/types/parties';
import { toast } from 'sonner';
import { suppliersApi } from '@/api/suppliers';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { formatEgp } from '@/lib/money';
import { useSupplierWrite } from '../hooks/useSuppliers';

export function DeleteSupplierDialog({ supplier, onClose }: { supplier: SupplierRow | null; onClose: () => void }) {
  const del = useSupplierWrite((id: number) => suppliersApi.remove(id), () => { toast.success('تم حذف المورد'); onClose(); });
  const owed = (supplier?.outstanding ?? 0) > 0;
  return (
    <DialogShell
      open={supplier !== null} onOpenChange={(o) => !o && onClose()} size="md" title="حذف مورد" description="تبقى فواتيره ودفعاته القديمة محفوظة في السجلات."
      footer={<>
        <Button variant="danger" disabled={del.isPending || !supplier || owed} onClick={() => supplier && del.mutate(supplier.id)}>{del.isPending ? 'جارٍ الحذف…' : 'حذف'}</Button>
        <Button variant="outline" onClick={onClose}>إلغاء</Button>
      </>}
    >
      {supplier && (owed
        ? <p className="rounded-lg bg-warning-soft p-3 text-sm text-warning">لا يمكن حذف <strong>{supplier.name}</strong> لأن لديه مديونية قدرها {formatEgp(supplier.outstanding)}. سدّدها أولًا.</p>
        : <p className="text-sm">هل تريد حذف <strong>{supplier.name}</strong>؟</p>)}
    </DialogShell>
  );
}
