import type { RepairStatus } from '@shared/types/enums';
import { cn } from '@/lib/cn';
import { REPAIR_STATUS_LABEL, STATUS_ORDER, STATUS_STYLE } from '@/lib/labels';

/** The three workshop states as one segmented control: tap a state to move the device there (any direction). */
export function StatusControl({ value, onChange, disabled, locked }: { value: RepairStatus; onChange: (s: RepairStatus) => void; disabled?: boolean; locked?: Partial<Record<RepairStatus, string>> }) {
  return (
    <div role="group" aria-label="حالة الجهاز" className="inline-flex overflow-hidden rounded-lg border border-border bg-card">
      {STATUS_ORDER.map((s) => {
        const on = s === value;
        const why = locked?.[s];
        return (
          <button
            key={s} type="button" aria-pressed={on} disabled={disabled || on || !!why} title={why} onClick={() => onChange(s)}
            className={cn('flex items-center gap-2 border-s border-border px-4 py-2 text-sm font-semibold first:border-s-0', on ? STATUS_STYLE[s].badge : why ? 'cursor-not-allowed text-muted/50' : 'text-muted hover:bg-background hover:text-foreground')}
          >
            <span className={cn('size-2 rounded-full', on ? STATUS_STYLE[s].dot : 'bg-border')} />
            {REPAIR_STATUS_LABEL[s]}
          </button>
        );
      })}
    </div>
  );
}
