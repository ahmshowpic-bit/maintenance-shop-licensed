import type { ItemSearchResult } from '@shared/types/inventory';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { inventoryApi } from '@/api/inventory';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { compatText, itemLabel } from '@/lib/itemName';
import { formatEgp } from '@/lib/money';
import { useDebounced } from '@/modules/devices/hooks/useDebounced';

/**
 * Type-ahead over the inventory. With nothing typed it offers the most used items (nothing to type for the usual stock);
 * when the typed name is not in the inventory the last option adds it as a NEW item. ↑ ↓ Enter Esc work.
 */
export function ItemCombobox({ lineKey, onPickItem, onPickNew, autoFocus, invalid }: {
  lineKey: number; onPickItem: (it: ItemSearchResult) => void; onPickNew: (name: string) => void; autoFocus?: boolean; invalid?: boolean;
}) {
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const q = useDebounced(text.trim(), 200);
  const res = useQuery({ queryKey: ['inventory', 'invoice-pick', q], queryFn: () => inventoryApi.searchItems({ q, limit: 8 }), enabled: open });
  const rows = res.data ?? [];
  const name = text.trim();
  const exact = rows.some((r) => r.name.trim().toLowerCase() === name.toLowerCase());
  const canAdd = name.length > 0 && !exact;
  const count = rows.length + (canAdd ? 1 : 0);

  const pick = (i: number) => {
    const it = rows[i];
    if (it) onPickItem(it); else if (canAdd) onPickNew(name);
    setText(''); setOpen(false); setActive(0);
  };

  return (
    <div className="relative">
      <Input
        data-line={lineKey} data-field="item" autoFocus={autoFocus} role="combobox" aria-expanded={open} aria-autocomplete="list" aria-invalid={invalid}
        placeholder="اكتب اسم الصنف أو اختر من القائمة" value={text} autoComplete="off"
        onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
        onChange={(e) => { setText(e.target.value); setOpen(true); setActive(0); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((a) => Math.min(a + 1, Math.max(count - 1, 0))); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          else if (e.key === 'Enter' && open && count > 0) { e.preventDefault(); pick(active); }
          else if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); }
        }}
      />
      {open && (
        <ul role="listbox" aria-label="أصناف المخزون" className="absolute inset-x-0 top-full z-30 mt-1 max-h-64 overflow-auto rounded-lg border border-border bg-card shadow-lg">
          {res.isPending && <li className="p-3 text-sm text-muted">جارٍ البحث…</li>}
          {!res.isPending && count === 0 && <li className="p-3 text-sm text-muted">المخزون فارغ. اكتب اسم الصنف لإضافته.</li>}
          {rows.map((it, i) => (
            <li key={it.id} role="option" aria-selected={i === active} onMouseDown={(e) => { e.preventDefault(); pick(i); }} onMouseEnter={() => setActive(i)}
              className={cn('flex cursor-pointer items-center justify-between gap-3 px-3 py-2', i === active && 'bg-primary-soft')}>
              <span><span className="font-semibold">{itemLabel(it.name, it.brand)}</span><span className="block text-xs text-muted">{[it.categoryName, compatText(it.compatibleModels, 4)].filter(Boolean).join(' · ')}</span></span>
              <span className="whitespace-nowrap text-xs text-muted">متاح {it.quantity} · جملة {formatEgp(it.purchasePrice)}</span>
            </li>
          ))}
          {canAdd && (
            <li role="option" aria-selected={active === rows.length} onMouseDown={(e) => { e.preventDefault(); pick(rows.length); }} onMouseEnter={() => setActive(rows.length)}
              className={cn('flex cursor-pointer items-center gap-2 border-t border-border px-3 py-2.5 font-semibold text-primary', active === rows.length && 'bg-primary-soft')}>
              <Plus size={16} />إضافة «{name}» كصنف جديد في المخزون
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
