import type { RepairDetails } from '@shared/types/repairs';
import { useEffect, useState } from 'react';
import { MoneyInput } from '@/components/MoneyInput';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/input';
import { formatEgp, type Piastres } from '@/lib/money';
import { useRepairActions } from '../hooks/useRepairs';

/** Labor and discount. "Final price" is a shortcut that just works out the discount for you. */
export function PricingPanel({ details, bare }: { details: RepairDetails; bare?: boolean }) {
  const { repair } = details;
  const { updatePricing } = useRepairActions(repair.id);
  const [labor, setLabor] = useState<Piastres | null>(repair.laborCost);
  const [discount, setDiscount] = useState<Piastres | null>(repair.discount);
  const [final, setFinal] = useState<Piastres | null>(null);

  // the server numbers changed (a part was added, a payment…): show them
  useEffect(() => { setLabor(repair.laborCost); setDiscount(repair.discount); setFinal(null); }, [repair.laborCost, repair.discount, repair.partsTotal]);

  const l = labor ?? 0, d = discount ?? 0;
  const total = repair.partsTotal + l - d;
  const changed = l !== repair.laborCost || d !== repair.discount;
  const error = d > repair.partsTotal + l ? 'الخصم أكبر من (القطع + الأجرة)'
    : total < repair.paidTotal ? `الإجمالي أقل من المدفوع (${formatEgp(repair.paidTotal)}) — عدّل الدفعات أولاً` : undefined;
  const base = repair.partsTotal + l;
  const finalError = final !== null && final > base ? `أكبر من (القطع + الأجرة) = ${formatEgp(base)}` : undefined;

  return (
    <section aria-label="التسعير" className="space-y-3">
      {!bare && <h3 className="text-sm font-bold text-primary">التسعير</h3>}
      <div className="grid grid-cols-2 gap-3">
        <Field label="أجرة اليد (ج.م)" htmlFor={`labor-${repair.id}`}><MoneyInput id={`labor-${repair.id}`} value={labor} onChange={setLabor} /></Field>
        <Field label="الخصم (ج.م)" htmlFor={`discount-${repair.id}`}><MoneyInput id={`discount-${repair.id}`} value={discount} onChange={setDiscount} /></Field>
      </div>
      <div className="flex items-end gap-2">
        <Field label="أو حدّد السعر النهائي المتفق عليه" htmlFor={`final-${repair.id}`} error={finalError} className="flex-1">
          <MoneyInput id={`final-${repair.id}`} value={final} onChange={setFinal} placeholder="مثال: 600" />
        </Field>
        <Button variant="outline" disabled={final === null || !!finalError} onClick={() => { setDiscount(base - (final as number)); setFinal(null); }}>احسب الخصم</Button>
      </div>
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      <div className="flex items-center justify-between gap-3">
        <div className="text-sm">الإجمالي بعد التعديل: <strong data-testid="pricing-total">{formatEgp(total)}</strong></div>
        <Button size="sm" disabled={!changed || !!error || updatePricing.isPending} onClick={() => updatePricing.mutate({ laborCost: l, discount: d })}>حفظ التسعير</Button>
      </div>
    </section>
  );
}
