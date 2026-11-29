import { cn } from '@/lib/cn';

/** Ready-made choices as one-tap pills (single choice). Tapping the chosen one again clears it when `clearable`. */
export function ChoiceChips<T extends string | number>({ options, value, onChange, label, clearable, size = 'md' }: {
  options: Array<{ value: T; label: string }>; value: T | null; onChange: (v: T | null) => void; label: string; clearable?: boolean; size?: 'sm' | 'md';
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={String(o.value)} type="button" role="radio" aria-checked={on}
            onClick={() => onChange(on && clearable ? null : o.value)}
            className={cn('rounded-full border font-semibold transition-colors', size === 'sm' ? 'px-2.5 py-1 text-xs' : 'px-3.5 py-1.5 text-sm',
              on ? 'border-primary bg-primary text-white' : 'border-border bg-card text-foreground hover:border-primary/60 hover:bg-primary-soft/50')}
          >{o.label}</button>
        );
      })}
    </div>
  );
}

/** Suggestions that ADD something (not a selection): brands, models, quick items… */
export function SuggestionChips({ items, onPick, label }: { items: Array<{ key: string | number; label: string; hint?: string }>; onPick: (key: string | number) => void; label: string }) {
  if (items.length === 0) return null;
  return (
    <div aria-label={label} className="flex flex-wrap gap-1.5">
      {items.map((i) => (
        <button key={i.key} type="button" data-wizard-chip onClick={() => onPick(i.key)} className="rounded-full border border-dashed border-primary/50 bg-primary-soft/40 px-2.5 py-1 text-xs font-semibold text-primary hover:bg-primary-soft">
          {i.label}{i.hint && <span className="ms-1 font-normal text-muted">{i.hint}</span>}
        </button>
      ))}
    </div>
  );
}
