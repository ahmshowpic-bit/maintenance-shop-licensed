import type { ItemSearchResult } from '@shared/types/inventory';
import type { RepairDetails, RepairItemLine } from '@shared/types/repairs';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { MoneyInput } from '@/components/MoneyInput';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { itemLabel } from '@/lib/itemName';
import { formatEgp, type Piastres } from '@/lib/money';
import { useRepairActions } from '../hooks/useRepairs';
import { problemFromPart } from '../lib/repairForm';
import { PartPicker } from './PartPicker';

function PartRowView({ line, repairId }: { line: RepairItemLine; repairId: number }) {
  const { removePart } = useRepairActions(repairId);
  const [confirm, setConfirm] = useState(false);
  // A consumable (glue, tape…) is used up: removing it from the job never puts it back on the shelf.
  const consumed = line.itemKind === 'consumable';
  const [restore, setRestore] = useState(!consumed);
  return (
    <li className="space-y-2 px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold">
            {itemLabel(line.itemName, line.itemBrand)}
            {consumed && <span className="ms-2 rounded bg-warning-soft px-1.5 py-0.5 text-[11px] font-bold text-warning">مادة استهلاكية</span>}
          </div>
          <div className="text-xs text-muted">{line.quantity} × {formatEgp(line.priceAtTime)}</div>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-sm font-bold">{formatEgp(line.lineTotal)}</span>
          <button type="button" aria-label={`إزالة ${itemLabel(line.itemName, line.itemBrand)}`} onClick={() => setConfirm(true)} className="rounded-md p-1.5 text-muted hover:bg-danger-soft hover:text-danger"><Trash2 size={15} /></button>
        </div>
      </div>
      {confirm && (
        <div className="space-y-2 rounded-lg bg-danger-soft/60 p-3 text-sm">
          {consumed ? (
            <p className="text-xs text-muted">المادة الاستهلاكية بتتستهلك، مش بترجع للمخزن.</p>
          ) : (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={restore} onChange={(e) => setRestore(e.target.checked)} className="size-4 accent-primary" />
              إرجاع القطعة إلى المخزون (لم تُستخدم فعلاً)
            </label>
          )}
          <div className="flex gap-2">
            <Button size="sm" variant="danger" disabled={removePart.isPending}
              onClick={() => removePart.mutate({ lineId: line.id, restoreStock: consumed ? false : restore }, { onSuccess: () => setConfirm(false) })}>تأكيد الإزالة</Button>
            <Button size="sm" variant="outline" onClick={() => setConfirm(false)}>تراجع</Button>
          </div>
        </div>
      )}
    </li>
  );
}

/** Parts of an existing repair: list, remove (back to stock or consumed), and add more through the same picker. */
export function PartsPanel({ details, bare }: { details: RepairDetails; bare?: boolean }) {
  const { repair, items } = details;
  const { addParts, updateInfo } = useRepairActions(repair.id);
  const [staged, setStaged] = useState<ItemSearchResult | null>(null);
  const [qty, setQty] = useState(1);
  const [price, setPrice] = useState<Piastres | null>(null);
  const stage = (it: ItemSearchResult) => { setStaged(it); setQty(1); setPrice(it.sellPrice); };
  const qtyError = staged && (qty < 1 || qty > staged.quantity) ? `المتاح ${staged.quantity} فقط` : undefined;

  return (
    <section aria-label="القطع" className="space-y-3">
      {!bare && <h3 className="text-sm font-bold text-primary">القطع المستخدمة</h3>}
      {items.length > 0
        ? <ul className="divide-y divide-border rounded-lg border border-border">{items.map((l) => <PartRowView key={l.id} line={l} repairId={repair.id} />)}</ul>
        : <p className="rounded-lg border border-dashed border-border p-3 text-center text-sm text-muted">لا توجد قطع على هذه العملية</p>}

      {staged ? (
        <div className="space-y-3 rounded-lg bg-background p-3" role="group" aria-label="إضافة قطعة">
          <div className="text-sm"><span className="font-bold">{itemLabel(staged.name, staged.brand)}</span>{staged.kind === 'consumable' && <span className="ms-2 rounded bg-warning-soft px-1.5 py-0.5 text-[11px] font-bold text-warning">مادة استهلاكية</span>} <span className="text-muted">— المتاح {staged.quantity}</span></div>
          <div className="grid grid-cols-2 gap-2">
            <Field label="الكمية" htmlFor={`add-qty-${repair.id}`} error={qtyError}>
              <Input id={`add-qty-${repair.id}`} type="number" min={1} aria-invalid={!!qtyError} value={qty} onChange={(e) => setQty(Math.floor(Number(e.target.value)) || 0)} />
            </Field>
            <Field label="سعر الوحدة (ج.م)" htmlFor={`add-price-${repair.id}`}><MoneyInput id={`add-price-${repair.id}`} value={price} onChange={setPrice} /></Field>
          </div>
          <div className="flex gap-2">
            <Button size="sm" disabled={!!qtyError || price === null || addParts.isPending}
              onClick={() => addParts.mutate([{ itemId: staged.id, quantity: qty, unitPrice: price as number }], { onSuccess: () => {
                const implied = problemFromPart(staged);   // a screen on a repair with no fault written yet → the fault is «شاشة»
                if (implied && !repair.problem?.trim()) updateInfo.mutate({ problem: implied });
                setStaged(null);
              } })}>إضافة للعملية</Button>
            <Button size="sm" variant="outline" onClick={() => setStaged(null)}>إلغاء</Button>
          </div>
        </div>
      ) : <PartPicker onPick={stage} placeholder="أضف قطعة أو مادة استهلاكية: ابحث بالموديل أو النوع…" />}
    </section>
  );
}
