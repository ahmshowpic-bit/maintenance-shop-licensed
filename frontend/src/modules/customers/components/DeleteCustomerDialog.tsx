import type { CustomerRow } from '@shared/types/parties';
import { toast } from 'sonner';
import { customersApi } from '@/api/customers';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { formatEgp } from '@/lib/money';
import { useCustomerWrite } from '../hooks/useCustomers';

export function DeleteCustomerDialog({ customer, onClose }: { customer: CustomerRow | null; onClose: () => void }) {
  const del = useCustomerWrite((id: number) => customersApi.remove(id), () => { toast.success('تم حذف العميل'); onClose(); });
  const owes = (customer?.remaining ?? 0) > 0;
  return (
    <DialogShell
      open={customer !== null} onOpenChange={(o) => !o && onClose()} size="md" title="حذف عميل" description="عمليات الصيانة القديمة تبقى محفوظة باسمه."
      footer={<>
        <Button variant="danger" disabled={del.isPending || !customer || owes} onClick={() => customer && del.mutate(customer.id)}>{del.isPending ? 'جارٍ الحذف…' : 'حذف'}</Button>
        <Button variant="outline" onClick={onClose}>إلغاء</Button>
      </>}
    >
      {customer && (owes
        ? <p className="rounded-lg bg-warning-soft p-3 text-sm text-warning">لا يمكن حذف <strong>{customer.name}</strong> لأن لديه مبلغًا متبقيًا قدره {formatEgp(customer.remaining)}. سدّد المبلغ من صفحة الصيانة أولًا.</p>
        : <p className="text-sm">هل تريد حذف <strong>{customer.name}</strong>؟</p>)}
    </DialogShell>
  );
}
