import { STOCK_REASON_LABEL } from '@shared/types/enums';
import type { InventoryItem } from '@shared/types/inventory';
import { useEffect, useState } from 'react';
import { itemLabel } from '@/lib/itemName';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { formatDateTime } from '@/lib/dates';
import { formatEgp } from '@/lib/money';
import { useMovements } from '../hooks/useInventory';
import { userErrorText } from '@/lib/userError';

const PAGE = 20;
const th = 'whitespace-nowrap px-3 py-2 text-start text-xs font-bold text-muted';

export function MovementsDialog({ item, onClose }: { item: InventoryItem | null; onClose: () => void }) {
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [item?.id]);
  const q = useMovements(item?.id ?? null, page);
  const rows = q.data?.rows ?? [];
  const total = q.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE));

  return (
    <DialogShell open={item !== null} onOpenChange={(o) => !o && onClose()} size="lg" title={item ? `سجل حركات: ${itemLabel(item.name, item.brand)}` : ''} description="كل تغيير في الكمية مسجّل هنا ولا يُحذف">
      {q.isPending ? <p className="p-8 text-center text-muted">جارٍ التحميل…</p>
        : q.isError ? <p role="alert" className="p-8 text-center text-danger">{userErrorText(q.error, 'تعذّر تحميل الحركات.')}</p>
        : rows.length === 0 ? <p className="p-8 text-center text-muted">لا توجد حركات بعد</p>
        : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-sm">
              <thead className="border-b border-border bg-background/70"><tr><th className={th}>التاريخ</th><th className={th}>النوع</th><th className={th}>التغيير</th><th className={th}>السعر وقتها</th><th className={th}>ملاحظة</th></tr></thead>
              <tbody className="divide-y divide-border">
                {rows.map((m) => (
                  <tr key={m.id}>
                    <td className="whitespace-nowrap px-3 py-2.5 text-xs text-muted">{formatDateTime(m.createdAt)}</td>
                    <td className="px-3 py-2.5">{STOCK_REASON_LABEL[m.reason]}</td>
                    <td className={`px-3 py-2.5 font-bold ${m.changeQty > 0 ? 'text-success' : 'text-danger'}`} dir="ltr">{m.changeQty > 0 ? `+${m.changeQty}` : m.changeQty}</td>
                    <td className="px-3 py-2.5">{m.priceAtTime === null ? '—' : formatEgp(m.priceAtTime)}</td>
                    <td className="px-3 py-2.5 text-muted">{m.note ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      {total > PAGE && (
        <div className="mt-3 flex items-center justify-between text-sm text-muted">
          <span>صفحة {page} / {pages}</span>
          <div className="flex gap-1">
            <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>السابق</Button>
            <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>التالي</Button>
          </div>
        </div>
      )}
    </DialogShell>
  );
}
