import { Trash2 } from 'lucide-react';
import { MoneyInput } from '@/components/MoneyInput';
import { Input } from '@/components/ui/input';
import { itemLabel } from '@/lib/itemName';
import { formatEgp } from '@/lib/money';
import { unitPriceOf, type PartRow } from '../lib/repairForm';

/** Rows of parts on the new-repair form: quantity, editable unit price, line total, remove. */
export function PartsEditor({ parts, errors, onChange }: {
  parts: PartRow[]; errors: Record<string, string>; onChange: (parts: PartRow[]) => void;
}) {
  if (!parts.length) return <p className="rounded-lg border border-dashed border-border p-4 text-center text-sm text-muted">لم تُضف أي قطعة بعد</p>;
  const set = (key: string, patch: Partial<PartRow>) => onChange(parts.map((p) => (p.key === key ? { ...p, ...patch } : p)));
  return (
    <ul className="divide-y divide-border rounded-lg border border-border" aria-label="القطع المستخدمة">
      {parts.map((p) => {
        const err = errors[`part-${p.key}`];
        return (
          <li key={p.key} className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2 px-3 py-2.5 sm:grid-cols-[1fr_5.5rem_8rem_6.5rem_2rem]">
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold">{itemLabel(p.name, p.brand)}</div>
              <div className={err ? 'text-xs text-danger' : 'text-xs text-muted'}>{err ?? `المتاح: ${p.available}`}</div>
            </div>
            <Input
              type="number" min={1} aria-label={`الكمية — ${itemLabel(p.name, p.brand)}`} aria-invalid={!!err} className="h-9 text-center" value={p.quantity}
              onChange={(e) => set(p.key, { quantity: Math.floor(Number(e.target.value)) || 0 })}
            />
            <MoneyInput aria-label={`سعر الوحدة — ${itemLabel(p.name, p.brand)}`} className="h-9" value={unitPriceOf(p)} onChange={(v) => set(p.key, { unitPrice: v ?? 0 })} />
            <div className="text-end text-sm font-bold">{formatEgp(unitPriceOf(p) * p.quantity)}</div>
            <button type="button" aria-label={`حذف ${itemLabel(p.name, p.brand)}`} onClick={() => onChange(parts.filter((x) => x.key !== p.key))} className="rounded-md p-1.5 text-muted hover:bg-danger-soft hover:text-danger"><Trash2 size={16} /></button>
          </li>
        );
      })}
    </ul>
  );
}
