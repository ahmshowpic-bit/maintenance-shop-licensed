import type { CustomerRow } from '@shared/types/parties';
import { Pencil, UserPlus } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { formatDate } from '@/lib/dates';
import { formatEgp } from '@/lib/money';
import { canRepeatFor } from '@/modules/devices/lib/sameCustomer';
import { useCustomerRepairs } from '../hooks/useCustomers';
import { userErrorText } from '@/lib/userError';

// the header stays pinned while the repairs scroll underneath it
const th = 'sticky top-0 z-10 whitespace-nowrap border-b border-border bg-background px-3 py-2 text-start text-xs font-bold text-muted';

/** The customer's file: contact data, money, and every repair (click one to open it in the repairs page). */
export function CustomerDetailsDialog({ customer, onClose, onEdit, onNewDevice }: { customer: CustomerRow | null; onClose: () => void; onEdit: (c: CustomerRow) => void; onNewDevice: (c: CustomerRow) => void }) {
  const navigate = useNavigate();
  const repairs = useCustomerRepairs(customer?.id ?? null);
  const rows = repairs.data?.rows ?? [];

  return (
    <DialogShell open={customer !== null} onOpenChange={(o) => !o && onClose()} size="lg" title={customer?.name ?? ''} description={customer?.phone ?? 'بدون رقم هاتف'}
      footer={customer && (
        <>
          {canRepeatFor(customer) && <Button onClick={() => onNewDevice(customer)}><UserPlus size={16} />جهاز جديد</Button>}
          <Button variant="outline" onClick={() => onEdit(customer)}><Pencil size={16} />تعديل البيانات</Button>
        </>
      )}
    >
      {customer && (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-lg border border-border p-3"><div className="text-xs text-muted">الإجمالي</div><div className="font-extrabold">{formatEgp(customer.totalBilled)}</div></div>
            <div className="rounded-lg border border-border p-3"><div className="text-xs text-muted">المدفوع</div><div className="font-extrabold text-success">{formatEgp(customer.totalPaid)}</div></div>
            <div className="rounded-lg border border-border p-3"><div className="text-xs text-muted">المتبقي</div><div className={`font-extrabold ${customer.remaining > 0 ? 'text-warning' : ''}`}>{formatEgp(customer.remaining)}</div></div>
          </div>
          {customer.notes && <p className="rounded-lg bg-background p-3 text-sm text-muted">{customer.notes}</p>}

          <h3 className="font-bold">عمليات الصيانة ({customer.repairsCount})</h3>
          {repairs.isPending ? <p className="p-6 text-center text-muted">جارٍ التحميل…</p>
            : repairs.isError ? <p role="alert" className="p-6 text-center text-danger">{userErrorText(repairs.error, 'تعذّر تحميل عمليات هذا العميل.')}</p>
            : rows.length === 0 ? <p className="p-6 text-center text-muted">لا توجد عمليات صيانة لهذا العميل</p>
            : (
              <>
              {/* a customer with many devices scrolls inside this box instead of stretching the window */}
              <div className="max-h-[min(44vh,400px)] overflow-auto rounded-lg border border-border">
                <table className="w-full min-w-[560px] border-separate border-spacing-0 text-sm">
                  <thead><tr><th className={th}>الكود</th><th className={th}>الجهاز</th><th className={th}>الحالة</th><th className={th}>الإجمالي</th><th className={th}>المتبقي</th><th className={th}>الاستلام</th></tr></thead>
                  <tbody className="[&>tr:not(:last-child)>td]:border-b [&>tr:not(:last-child)>td]:border-border">
                    {rows.map((r) => (
                      <tr key={r.id} className="cursor-pointer hover:bg-primary-soft/40" onClick={() => { onClose(); navigate(`/repairs?open=${r.id}`); }}>
                        <td className="px-3 py-2.5 font-bold text-primary ltr">{r.deviceCode}</td>
                        <td className="px-3 py-2.5">{r.deviceModel || r.deviceType}</td>
                        <td className="px-3 py-2.5"><StatusBadge status={r.status} failed={r.isFailed} /></td>
                        <td className="px-3 py-2.5">{formatEgp(r.total)}</td>
                        <td className={`px-3 py-2.5 font-bold ${r.remaining > 0 ? 'text-warning' : 'text-muted'}`}>{formatEgp(r.remaining)}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-xs text-muted">{formatDate(r.receivedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {(repairs.data?.total ?? 0) > rows.length && <p className="text-xs text-muted">المعروض أحدث {rows.length} عملية من إجمالي {repairs.data?.total}</p>}
              </>
            )}
        </div>
      )}
    </DialogShell>
  );
}
