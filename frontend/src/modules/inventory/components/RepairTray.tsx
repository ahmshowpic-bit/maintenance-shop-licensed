import { Wrench, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { formatEgp } from '@/lib/money';
import { computeTotals, type RepairFormState } from '@/modules/devices/lib/repairForm';

/** The repair being put together while the owner searches the stock. Sticks to the bottom of the page. */
export function RepairTray({ form, onFinish, onClear }: { form: RepairFormState; onFinish: () => void; onClear: () => void }) {
  const t = computeTotals(form);
  const count = form.parts.reduce((n, p) => n + p.quantity, 0);
  return (
    <div role="region" aria-label="الصيانة الجارية" className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center gap-3 rounded-xl border border-primary/30 bg-card p-3 shadow-lg">
      <Wrench size={18} className="shrink-0 text-primary" />
      <div className="min-w-0 flex-1">
        <div className="text-sm font-bold">{count === 0 ? 'صيانة بدون قطع' : `صيانة جارية: ${count} قطعة`}</div>
        <div className="truncate text-xs text-muted">
          {form.parts.length ? form.parts.map((p) => `${p.name}${p.quantity > 1 ? ` ×${p.quantity}` : ''}`).join(' · ') : 'أجرة يد فقط'}
          {t.partsTotal > 0 && ` — القطع ${formatEgp(t.partsTotal)}`}
        </div>
      </div>
      <Button onClick={onFinish}>إتمام الصيانة</Button>
      <Button size="icon" variant="ghost" aria-label="إلغاء الصيانة الجارية" title="إلغاء الصيانة الجارية" onClick={onClear}><X size={16} /></Button>
    </div>
  );
}
