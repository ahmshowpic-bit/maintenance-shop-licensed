import type { ItemSearchResult } from '@shared/types/inventory';
import { Search } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/cn';
import { compatText, itemLabel } from '@/lib/itemName';
import { STOCK_LABEL, STOCK_STYLE } from '@/lib/labels';
import { formatEgp } from '@/lib/money';
import { useCategories, useItemSearch } from '../hooks/useRepairs';
import { useDebounced } from '../hooks/useDebounced';

/**
 * Search-as-you-type picker for spare parts. The server does the matching (name, brand, category, code, compatible models;
 * ignores case/spaces/dashes) and ranks by relevance → most used → name. With an empty box it shows the most-used parts.
 * Out-of-stock parts are listed but cannot be chosen. After a pick the box clears and keeps focus, so several parts can be added fast.
 * Keyboard: ↑ ↓ to move, Enter to choose, Esc to close.
 */
export function PartPicker({ onPick, autoFocus, placeholder = 'ابحث عن قطعة: موديل أو نوع أو شركة… مثال: a12 شاشة', openOnFocus = true, compact = false }: {
  onPick: (item: ItemSearchResult) => void; autoFocus?: boolean; placeholder?: string;
  /** false: the list stays closed until the owner types (or presses ↓), so a dialog opens small */
  openOnFocus?: boolean;
  /** a shorter results list */
  compact?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const wrap = useRef<HTMLDivElement>(null);
  const listId = useId();
  const debounced = useDebounced(query, 200);
  const search = useItemSearch(debounced.trim(), categoryId);
  const categories = useCategories();
  const results = useMemo(() => search.data ?? [], [search.data]);
  const pickable = (i: ItemSearchResult) => i.quantity > 0;
  // The list on screen belongs to an OLDER query while the owner is still typing or the new answer hasn't arrived.
  // Clicking it would add the wrong part, so it is dimmed and inert until the fresh results land.
  const stale = query.trim() !== debounced.trim() || search.isPlaceholderData;
  const pendingEnter = useRef(false);

  useEffect(() => setActive(-1), [results]);

  const choose = (item: ItemSearchResult) => {
    if (stale || !pickable(item)) return;
    onPick(item);
    setQuery('');
    setActive(-1);
    setOpen(false);
  };
  // Enter pressed while results were still loading: pick the first available match as soon as they arrive
  useEffect(() => {
    if (stale || !pendingEnter.current) return;
    pendingEnter.current = false;
    const first = results.find(pickable);
    if (first) choose(first);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stale, results]);

  const move = (dir: 1 | -1) => {
    if (!results.length) return;
    let i = active;
    for (let n = 0; n < results.length; n++) {
      i = (i + dir + results.length) % results.length;
      if (pickable(results[i]!)) { setActive(i); return; }
    }
  };

  return (
    <div
      ref={wrap} className="space-y-2"
      onBlur={(e) => { if (!wrap.current?.contains(e.relatedTarget as Node | null)) setOpen(false); }}
    >
      <div className="relative">
        <Search size={16} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-primary" />
        <input
          role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list" aria-label="بحث عن قطعة"
          aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
          autoFocus={autoFocus} autoComplete="off" value={query} placeholder={placeholder}
          className="h-10 w-full rounded-lg border-2 border-primary/40 bg-primary-soft/60 ps-9 pe-3 text-sm font-semibold text-foreground placeholder:font-medium placeholder:text-primary-hover"
          onFocus={() => { if (openOnFocus) setOpen(true); }}
          onChange={(e) => { pendingEnter.current = false; setQuery(e.target.value); setOpen(true); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); move(1); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
            else if (e.key === 'Enter') {
              e.preventDefault();
              if (stale) { pendingEnter.current = query.trim() !== ''; return; }
              const it = results[active] ?? (query.trim() ? results.find(pickable) : undefined);
              if (it) choose(it);
            }
            else if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); }
          }}
        />
      </div>

      {open && (
        <div className="space-y-2 rounded-lg border border-border bg-background/50 p-2">
          <div className="flex flex-wrap items-center gap-1.5" aria-label="تصنيف القطعة">
            {[{ id: null as number | null, name: 'الكل' }, ...(categories.data ?? [])].map((c) => (
              <button
                key={c.id ?? 'all'} type="button" aria-pressed={categoryId === c.id}
                onMouseDown={(e) => e.preventDefault()} onClick={() => setCategoryId(c.id)}
                className={cn('rounded-full border px-3 py-0.5 text-xs font-semibold', categoryId === c.id ? 'border-primary bg-primary text-white' : 'border-border bg-card text-muted hover:text-foreground')}
              >{c.name}</button>
            ))}
            {stale && <span role="status" className="ms-auto text-xs text-muted">جارٍ البحث…</span>}
          </div>
          <ul
            id={listId} role="listbox" aria-label="نتائج البحث" aria-busy={stale} onMouseDown={(e) => e.preventDefault()}
            className={cn(compact ? 'max-h-44' : 'max-h-64', 'divide-y divide-border overflow-y-auto rounded-md border border-border bg-card transition-opacity', stale && 'pointer-events-none opacity-50')}
          >
            {search.isError && <li className="p-3 text-sm text-danger">تعذّر تحميل القطع</li>}
            {!search.isError && !search.isPending && results.length === 0 && (
              <li className="p-3 text-sm text-muted">لا توجد قطع مطابقة{query.trim() ? ` لـ "${query.trim()}"` : ''}</li>
            )}
            {results.map((it, idx) => (
              <li
                key={it.id} id={`${listId}-${idx}`} role="option" aria-selected={idx === active} aria-disabled={!pickable(it)}
                onClick={() => choose(it)} onMouseEnter={() => pickable(it) && setActive(idx)}
                className={cn('flex items-center justify-between gap-3 px-3 py-2 text-sm', pickable(it) ? 'cursor-pointer' : 'cursor-not-allowed opacity-55', idx === active && 'bg-primary-soft')}
              >
                <div className="min-w-0">
                  <div className="truncate font-semibold">{itemLabel(it.name, it.brand)}</div>
                  <div className="truncate text-xs text-muted">{it.categoryName}{it.screenType ? ` · ${it.screenType}` : ''}</div>
                  {it.compatibleModels && it.compatibleModels.length > 0 && <div className="truncate text-xs text-muted">{compatText(it.compatibleModels, 5)}</div>}
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <Badge className={STOCK_STYLE[it.stockStatus]}>{it.stockStatus === 'out' ? STOCK_LABEL.out : `${STOCK_LABEL[it.stockStatus]} · ${it.quantity}`}</Badge>
                  <span className="min-w-16 text-end font-semibold">{formatEgp(it.sellPrice)}</span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
