import { cn } from '@/lib/cn';
import { WARRANTY_PRESETS, warrantyLabel } from '../lib/warranty';

/** Warranty length for the whole repair (parts and labor): quick choices plus a custom number of days. 0 = no warranty. */
export function WarrantyPicker({ value, onChange }: { value: number; onChange: (days: number) => void }) {
  const custom = !(WARRANTY_PRESETS as readonly number[]).includes(value);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2" role="group" aria-label="مدة الضمان">
        {WARRANTY_PRESETS.map((d) => (
          <button key={d} type="button" aria-pressed={value === d} onClick={() => onChange(d)}
            className={cn('rounded-full border px-3 py-1 text-sm font-semibold', value === d ? 'border-primary bg-primary text-white' : 'border-border hover:border-primary/60')}>
            {d === 0 ? 'بدون' : warrantyLabel(d)}
          </button>
        ))}
        <label className={cn('flex items-center gap-1 rounded-full border px-3 py-1 text-sm', custom ? 'border-primary' : 'border-border')}>
          <span className="text-muted">أخرى</span>
          <input type="number" min={1} max={3650} inputMode="numeric" aria-label="عدد أيام الضمان" className="w-16 bg-transparent text-center font-semibold outline-none"
            value={custom ? value : ''} onChange={(e) => { const n = Math.floor(Number(e.target.value)); if (Number.isFinite(n) && n >= 0) onChange(Math.min(n, 3650)); }} />
          <span className="text-muted">يوم</span>
        </label>
      </div>
      <p className="text-xs text-muted">الضمان يشمل القطع والشغل اليدوي (لحام، سوكت، ...) ويبدأ من يوم التسليم للعميل.</p>
    </div>
  );
}
