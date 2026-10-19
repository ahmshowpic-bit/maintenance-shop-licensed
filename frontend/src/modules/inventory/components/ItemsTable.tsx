import type { StockStatus } from '@shared/types/enums';
import type { InventoryItem } from '@shared/types/inventory';
import { ClipboardCheck, History, Pencil, ShoppingCart, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { compatText, itemLabel } from '@/lib/itemName';
import { STOCK_LABEL, STOCK_STYLE } from '@/lib/labels';
import { formatEgp } from '@/lib/money';
import { BrandBadge } from './BrandBadge';

const th = 'whitespace-nowrap px-3 py-2.5 text-start text-xs font-bold text-muted';
const td = 'px-3 py-3 align-middle';

export const stockStatusOf = (it: Pick<InventoryItem, 'quantity' | 'minQuantity'>): StockStatus =>
  it.quantity === 0 ? 'out' : it.quantity <= it.minQuantity ? 'low' : 'ok';

export interface ItemActions { onEdit: (it: InventoryItem) => void; onBuy: (it: InventoryItem) => void; onAdjust: (it: InventoryItem) => void; onHistory: (it: InventoryItem) => void; onDelete: (it: InventoryItem) => void }

export function ItemsTable({ rows, actions }: { rows: InventoryItem[]; actions: ItemActions }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[900px] text-sm">
        <thead className="border-b border-border bg-background/70">
          <tr>
            <th scope="col" className={th}>الصنف</th><th scope="col" className={th}>التصنيف</th><th scope="col" className={th}>الكمية</th>
            <th scope="col" className={th}>سعر الجملة</th><th scope="col" className={th}>سعر البيع</th><th scope="col" className={th}>إجراءات</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((it) => {
            const st = stockStatusOf(it);
            return (
              <tr key={it.id} className="hover:bg-primary-soft/40">
                <td className={td}>
                  <div className="flex flex-wrap items-center gap-2"><BrandBadge brand={it.brand} /><span className="font-semibold">{it.name}</span></div>
                  {it.internalCode && <div className="text-xs text-muted">كود: {it.internalCode}</div>}
                  {it.compatibleModels && it.compatibleModels.length > 0 && <div className="max-w-xs text-xs text-muted">{compatText(it.compatibleModels, 8)}</div>}
                </td>
                <td className={td}>{it.categoryName ?? '—'}</td>
                <td className={td}>
                  <div className="flex items-center gap-2">
                    <span className="text-base font-extrabold">{it.quantity}</span>
                    <Badge className={STOCK_STYLE[st]}>{STOCK_LABEL[st]}</Badge>
                  </div>
                  <div className="text-xs text-muted">الحد الأدنى {it.minQuantity}</div>
                </td>
                <td className={td}>{formatEgp(it.purchasePrice)}</td>
                <td className={`${td} font-semibold`}>{formatEgp(it.sellPrice)}</td>
                <td className={td}>
                  <div className="flex items-center gap-0.5">
                    <Button size="icon" variant="ghost" title="شراء من رأس المال" aria-label={`شراء ${itemLabel(it.name, it.brand)} من رأس المال`} onClick={() => actions.onBuy(it)}><ShoppingCart size={16} /></Button>
                    <Button size="icon" variant="ghost" title="جرد / تسوية الكمية" aria-label={`جرد ${itemLabel(it.name, it.brand)}`} onClick={() => actions.onAdjust(it)}><ClipboardCheck size={16} /></Button>
                    <Button size="icon" variant="ghost" title="سجل الحركات" aria-label={`سجل حركات ${itemLabel(it.name, it.brand)}`} onClick={() => actions.onHistory(it)}><History size={16} /></Button>
                    <Button size="icon" variant="ghost" title="تعديل" aria-label={`تعديل ${itemLabel(it.name, it.brand)}`} onClick={() => actions.onEdit(it)}><Pencil size={16} /></Button>
                    <Button size="icon" variant="ghost" title="حذف" aria-label={`حذف ${itemLabel(it.name, it.brand)}`} className="text-danger" onClick={() => actions.onDelete(it)}><Trash2 size={16} /></Button>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
