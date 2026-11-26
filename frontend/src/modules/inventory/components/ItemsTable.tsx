import { useState } from 'react';
import { ITEM_CONDITION_LABEL, ITEM_ORIGIN_LABEL, type StockStatus } from '@shared/types/enums';
import type { InventoryItem } from '@shared/types/inventory';
import { ClipboardCheck, History, Pencil, ShoppingCart, Trash2 } from 'lucide-react';
import { ActionMenu } from '@/components/ActionMenu';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { itemLabel } from '@/lib/itemName';
import { STOCK_LABEL, STOCK_STYLE } from '@/lib/labels';
import { formatEgp } from '@/lib/money';
import { BrandBadge } from './BrandBadge';

const th = 'whitespace-nowrap px-3 py-3 text-start text-[13px] font-bold text-foreground';
const td = 'px-3 py-4 align-middle';
const MODELS_SHOWN = 12;   // enough to show every model of a normal part; a longer list folds behind one tap (never silently hidden)
const QTY_COLOR: Record<StockStatus, string> = { ok: 'text-foreground', low: 'text-warning', out: 'text-danger' };

/** «يناسب:» followed by every compatible model as a small chip. A very long list shows the first few and a «عرض N أخرى» button that opens the rest. */
function CompatChips({ models }: { models: NonNullable<InventoryItem['compatibleModels']> }) {
  const [open, setOpen] = useState(false);
  const names = models.map((m) => (typeof m === 'string' ? m : m.name)).filter(Boolean);
  if (!names.length) return null;
  const hidden = names.length - MODELS_SHOWN;
  const shown = open || hidden <= 0 ? names : names.slice(0, MODELS_SHOWN);
  const chip = 'rounded-md bg-background px-2 py-0.5 text-xs font-semibold text-foreground';
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1">
      <span className="text-xs font-semibold text-foreground/70">يناسب:</span>
      {shown.map((n) => <span key={n} className={chip}>{n}</span>)}
      {hidden > 0 && (
        <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className={`${chip} cursor-pointer text-primary hover:bg-primary-soft`}>
          {open ? 'إخفاء' : `عرض ${hidden} أخرى`}
        </button>
      )}
    </div>
  );
}

/** The part's details (screen type, frame, condition, origin) as small chips, plus its notes, so they are visible in the list without opening the edit dialog. */
function SpecChips({ it }: { it: InventoryItem }) {
  const chips: string[] = [];
  if (it.screenType) chips.push(it.screenType);
  if (it.hasFrame !== null && it.hasFrame !== undefined) chips.push(it.hasFrame ? 'بإطار' : 'بدون إطار');
  chips.push(ITEM_CONDITION_LABEL[it.condition]);
  if (it.origin) chips.push(ITEM_ORIGIN_LABEL[it.origin]);
  const chip = 'rounded-md bg-primary-soft px-2 py-0.5 text-xs font-semibold text-primary';
  return (
    <div className="mt-1.5">
      <div className="flex flex-wrap items-center gap-1">{chips.map((c) => <span key={c} className={chip}>{c}</span>)}</div>
      {it.notes && <p className="mt-1 max-w-md truncate text-xs text-foreground/70" title={it.notes}>{it.notes}</p>}
    </div>
  );
}

export const stockStatusOf = (it: Pick<InventoryItem, 'quantity' | 'minQuantity'>): StockStatus =>
  it.quantity === 0 ? 'out' : it.quantity <= it.minQuantity ? 'low' : 'ok';

export interface ItemActions { onEdit: (it: InventoryItem) => void; onBuy: (it: InventoryItem) => void; onAdjust: (it: InventoryItem) => void; onHistory: (it: InventoryItem) => void; onDelete: (it: InventoryItem) => void }

export function ItemsTable({ rows, actions }: { rows: InventoryItem[]; actions: ItemActions }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[900px] text-sm">
        <thead className="border-b border-border bg-surface">
          <tr>
            <th scope="col" className={th}>الصنف</th><th scope="col" className={th}>التصنيف</th><th scope="col" className={th}>الكمية</th>
            <th scope="col" className={th}>سعر الجملة</th><th scope="col" className={th}>سعر البيع</th><th scope="col" className={th}>إجراءات</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((it) => {
            const st = stockStatusOf(it);
            return (
              <tr key={it.id} className="hover:bg-surface">
                <td className={td}>
                  <div className="flex flex-wrap items-center gap-2.5"><BrandBadge brand={it.brand} /><span className="text-[17px] font-bold text-foreground">{it.name}</span></div>
                  {it.internalCode && <div className="mt-0.5 text-xs font-semibold text-foreground/70">كود: {it.internalCode}</div>}
                  <SpecChips it={it} />
                  {it.compatibleModels && it.compatibleModels.length > 0 && <CompatChips models={it.compatibleModels} />}
                </td>
                <td className={td}>{it.categoryName ? <span className="rounded-full bg-background px-3 py-1 text-[13px] font-semibold text-foreground">{it.categoryName}</span> : '—'}</td>
                <td className={td}>
                  <div className="flex items-center gap-2.5">
                    <span className={`text-[22px] font-extrabold leading-none ${QTY_COLOR[st]}`}>{it.quantity}</span>
                    <div>
                      <Badge className={STOCK_STYLE[st]}>{STOCK_LABEL[st]}</Badge>
                      <div className="mt-0.5 text-xs font-medium text-foreground/70">الحد الأدنى {it.minQuantity}</div>
                    </div>
                  </div>
                </td>
                <td className={`${td} text-[15px] font-semibold text-foreground`}>{formatEgp(it.purchasePrice)}</td>
                <td className={`${td} text-[17px] font-bold text-info`}>{formatEgp(it.sellPrice)}</td>
                <td className={td}>
                  <div className="flex items-center gap-0.5">
                    <Button size="icon" variant="ghost" title="شراء من الدرج" aria-label={`شراء ${itemLabel(it.name, it.brand)} من الدرج`} onClick={() => actions.onBuy(it)}><ShoppingCart size={16} /></Button>
                    <ActionMenu label={`المزيد لـ ${itemLabel(it.name, it.brand)}`} entries={[
                      { label: 'جرد / تسوية الكمية', icon: <ClipboardCheck size={16} />, onSelect: () => actions.onAdjust(it) },
                      { label: 'سجل الحركات', icon: <History size={16} />, onSelect: () => actions.onHistory(it) },
                      { label: 'تعديل', icon: <Pencil size={16} />, onSelect: () => actions.onEdit(it) },
                      { label: 'حذف', icon: <Trash2 size={16} />, onSelect: () => actions.onDelete(it), danger: true },
                    ]} />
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
