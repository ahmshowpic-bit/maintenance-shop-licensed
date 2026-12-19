import { ITEM_CONDITION_LABEL, ITEM_ORIGIN_LABEL, type StockStatus } from '@shared/types/enums';
import type { InventoryItem } from '@shared/types/inventory';
import { ClipboardCheck, History, Pencil, ShoppingCart, Trash2 } from 'lucide-react';
import { ActionMenu } from '@/components/ActionMenu';
import { Button } from '@/components/ui/button';
import { itemLabel } from '@/lib/itemName';
import { STOCK_LABEL, STOCK_STYLE } from '@/lib/labels';
import { formatEgp } from '@/lib/money';
import { itemBrandTheme } from '../lib/brands';

const QTY_COLOR: Record<StockStatus, string> = { ok: 'text-foreground', low: 'text-warning', out: 'text-danger' };

/** «يناسب:» followed by every compatible model. The card grows and the chips wrap, so no compatibility is hidden or clipped. */
function CompatChips({ models }: { models: NonNullable<InventoryItem['compatibleModels']> }) {
  const names = models.map((m) => (typeof m === 'string' ? m : m.name)).filter(Boolean);
  if (!names.length) return null;
  const chip = 'max-w-full break-words rounded-md border border-border bg-background px-1.5 py-0.5 text-xs font-bold leading-4 text-foreground [overflow-wrap:anywhere]';
  return (
    <div data-compatible-models className="mt-1.5 flex min-w-0 flex-wrap items-center gap-1">
      <span className="shrink-0 text-xs font-extrabold text-foreground">يناسب:</span>
      {names.map((n) => <span key={n} className={chip}>{n}</span>)}
    </div>
  );
}

const SPEC_BASE = 'inline-flex max-w-full items-center break-words rounded-md px-1.5 py-0.5 text-[11px] font-bold leading-4 [overflow-wrap:anywhere]';
const COND_STYLE = { new: 'bg-emerald-50 text-emerald-700', refurbished: 'bg-amber-50 text-amber-700', used: 'bg-slate-100 text-slate-600' } as const;
/** Part details that matter when choosing a part: screen type, frame, condition, origin. Only the ones that are set are shown. */
function SpecChips({ it }: { it: InventoryItem }) {
  return (
    <div data-item-specs className="mt-1 flex flex-wrap items-center gap-1" dir="rtl">
      {it.screenType && <span className={`${SPEC_BASE} bg-sky-50 text-sky-700`} dir="ltr">{it.screenType}</span>}
      {it.hasFrame != null && <span className={`${SPEC_BASE} border border-border bg-background text-foreground`}>{it.hasFrame ? 'بإطار' : 'بدون إطار'}</span>}
      <span className={`${SPEC_BASE} ${COND_STYLE[it.condition]}`}>{ITEM_CONDITION_LABEL[it.condition]}</span>
      {it.origin && <span className={`${SPEC_BASE} ${it.origin === 'original' ? 'bg-indigo-50 text-indigo-700' : 'bg-slate-100 text-slate-600'}`}>{ITEM_ORIGIN_LABEL[it.origin]}</span>}
    </div>
  );
}

export const stockStatusOf = (it: Pick<InventoryItem, 'quantity' | 'minQuantity'>): StockStatus =>
  it.quantity === 0 ? 'out' : it.quantity <= it.minQuantity ? 'low' : 'ok';

export interface ItemActions { onEdit: (it: InventoryItem) => void; onBuy: (it: InventoryItem) => void; onAdjust: (it: InventoryItem) => void; onHistory: (it: InventoryItem) => void; onDelete: (it: InventoryItem) => void }

/** Compact cards that grow with their data: more items fit on screen, and long names, notes and compatibilities wrap in full. */
export function ItemsTable({ rows, actions }: { rows: InventoryItem[]; actions: ItemActions }) {
  return (
    <div className="grid grid-cols-1 items-start gap-2 bg-slate-100/80 p-2 lg:grid-cols-2 2xl:grid-cols-3" data-compact-inventory>
      {rows.map((it) => {
        const st = stockStatusOf(it);
        const theme = itemBrandTheme(it.brand, it.name);
        const label = itemLabel(it.name, it.brand);
        return (
          <article
            key={it.id}
            data-item-card
            className="relative min-w-0 rounded-[15px] border border-border bg-card px-3 py-2 shadow-sm"
            style={{ borderInlineStartWidth: 4, borderInlineStartColor: theme.border, backgroundImage: `linear-gradient(110deg, transparent 50%, ${theme.border}0d)` }}
          >
            <div className="flex min-w-0 items-start justify-between gap-2" dir="ltr">
              <div className="min-w-0 flex-1">
                <h3 className="max-w-full break-words pb-1.5 text-left text-[17px] font-black leading-6 [overflow-wrap:anywhere]" dir="rtl">
                  <bdi dir="auto" className="rounded-md px-2 py-0.5 [box-decoration-break:clone]" style={{ backgroundColor: theme.bg, color: theme.fg }}>{label}</bdi>
                </h3>
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="break-words text-xs font-semibold text-foreground/75 [overflow-wrap:anywhere]">{it.categoryName || '—'}</span>
                  <span className="text-[11px] font-semibold text-foreground/65">حد أدنى {it.minQuantity}</span>
                </div>
                <SpecChips it={it} />
              </div>
              <div className="shrink-0 text-center">
                <span className={`block text-2xl font-black leading-6 ${QTY_COLOR[st]}`}>{it.quantity}</span>
                <span className={`rounded px-1.5 py-0.5 text-[11px] font-extrabold ${STOCK_STYLE[st]}`}>{STOCK_LABEL[st]}</span>
              </div>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-1 gap-y-0 border-t border-border/70 pt-0.5" dir="ltr">
              <div className="flex min-w-0 flex-wrap gap-x-3 gap-y-0 text-[13px] leading-5" dir="rtl">
                <div><span className="font-semibold text-foreground/70">جملة </span><bdi className="font-extrabold text-foreground">{formatEgp(it.purchasePrice)}</bdi></div>
                <div><span className="font-semibold text-foreground/70">بيع </span><bdi className="text-[15px] font-black text-info">{formatEgp(it.sellPrice)}</bdi></div>
              </div>
              <div className="ml-auto flex shrink-0 items-center" dir="rtl">
                <Button variant="ghost" size="icon" className="h-10 w-10 text-blue-700" title="شراء من الدرج" aria-label={`شراء ${label} من الدرج`} onClick={() => actions.onBuy(it)}><ShoppingCart size={18} /></Button>
                <ActionMenu triggerClassName="h-10 w-10" label={`المزيد لـ ${label}`} entries={[
                  { label: 'جرد / تسوية الكمية', icon: <ClipboardCheck size={16} />, onSelect: () => actions.onAdjust(it) },
                  { label: 'سجل الحركات', icon: <History size={16} />, onSelect: () => actions.onHistory(it) },
                  { label: 'تعديل', icon: <Pencil size={16} />, onSelect: () => actions.onEdit(it) },
                  { label: 'حذف', icon: <Trash2 size={16} />, onSelect: () => actions.onDelete(it), danger: true },
                ]} />
              </div>
            </div>
            {!!it.compatibleModels?.length && <CompatChips models={it.compatibleModels} />}
            {it.notes && <p className="mt-1 break-words text-[11px] font-medium leading-4 text-foreground/70 [overflow-wrap:anywhere]">{it.notes}</p>}
            {it.internalCode && <p className="mt-1 break-words pb-0.5 text-[11px] font-medium text-foreground/70 [overflow-wrap:anywhere]" dir="auto">كود: {it.internalCode}</p>}
          </article>
        );
      })}
    </div>
  );
}
