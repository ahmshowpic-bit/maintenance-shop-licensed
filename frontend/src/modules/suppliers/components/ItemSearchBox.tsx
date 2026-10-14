import type { ItemSearchResult } from '@shared/types/inventory';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { inventoryApi } from '@/api/inventory';
import { Input } from '@/components/ui/input';
import { formatEgp } from '@/lib/money';
import { useDebounced } from '@/modules/devices/hooks/useDebounced';

/** Pick an existing inventory item (read-only use of the inventory search). */
export function ItemSearchBox({ id, onPick, invalid }: { id: string; onPick: (item: ItemSearchResult) => void; invalid?: boolean }) {
  const [text, setText] = useState('');
  const q = useDebounced(text.trim(), 250);
  const res = useQuery({ queryKey: ['inventory', 'supplier-pick', q], queryFn: () => inventoryApi.searchItems({ q, limit: 8 }), enabled: q.length > 0 });
  const rows = res.data ?? [];

  return (
    <div className="space-y-2">
      <Input id={id} aria-invalid={invalid} placeholder="ابحث في المخزون: اسم الصنف أو الكود أو الموديل" value={text} onChange={(e) => setText(e.target.value)} />
      {q && (
        <ul className="max-h-48 divide-y divide-border overflow-auto rounded-lg border border-border bg-card" role="listbox" aria-label="نتائج المخزون">
          {res.isPending ? <li className="p-3 text-sm text-muted">جارٍ البحث…</li>
            : rows.length === 0 ? <li className="p-3 text-sm text-muted">لا توجد نتائج. يمكنك كتابة اسم صنف غير مسجل بالمخزون.</li>
            : rows.map((it) => (
              <li key={it.id}>
                <button type="button" role="option" aria-selected={false} className="flex w-full items-center justify-between gap-3 px-3 py-2 text-start hover:bg-primary-soft/50" onClick={() => { onPick(it); setText(''); }}>
                  <span><span className="font-semibold">{it.name}</span><span className="block text-xs text-muted">{[it.categoryName, it.brand].filter(Boolean).join(' · ')}</span></span>
                  <span className="whitespace-nowrap text-xs text-muted">متاح {it.quantity} · {formatEgp(it.sellPrice)}</span>
                </button>
              </li>
            ))}
        </ul>
      )}
    </div>
  );
}
