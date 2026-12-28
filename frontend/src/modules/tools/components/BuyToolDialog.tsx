import type { ToolRow } from '@shared/types/inventory';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { inventoryApi } from '@/api/inventory';
import { treasuryApi } from '@/api/treasury';
import { MoneyInput } from '@/components/MoneyInput';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { formatEgp, type Piastres } from '@/lib/money';
import { parseCount } from '@/modules/inventory/lib/itemForm';
import { useToolWrite } from '../hooks/useTools';

/** «شراء» on an existing tool: more of the same from outside the suppliers, paid out of the drawer. */
export function BuyToolDialog({ tool, onClose }: { tool: ToolRow | null; onClose: () => void }) {
  const [quantity, setQuantity] = useState('1');
  const [unitCost, setUnitCost] = useState<Piastres | null>(null);
  const [error, setError] = useState<string | null>(null);
  const drawer = useQuery({ queryKey: ['treasury', 'summary'], queryFn: () => treasuryApi.summary(), enabled: tool !== null });

  const q = parseCount(quantity);
  const total = typeof q === 'number' && unitCost !== null ? q * unitCost : 0;
  const balance = drawer.data?.capital.balance ?? 0;

  const save = useToolWrite(async (v: { id: number; quantity: number; unitCost: number }) => inventoryApi.purchase(v.id, { quantity: v.quantity, unitCost: v.unitCost, updatePurchasePrice: true }),
    () => { toast.success(`تم الشراء من الدرج (${formatEgp(total)})`); onClose(); });

  const submit = () => {
    setError(null);
    if (!tool) return;
    if (typeof q !== 'number' || q < 1) return setError('الكمية يجب أن تكون 1 أو أكثر');
    if (unitCost === null) return setError('سعر الوحدة مطلوب');
    if (balance - total < 0) return setError(`الدرج فيه ${formatEgp(Math.max(balance, 0))} والمطلوب ${formatEgp(total)}`);
    save.mutate({ id: tool.id, quantity: q, unitCost });
  };

  return (
    <DialogShell open={tool !== null} onOpenChange={(o) => { if (!o) { setQuantity('1'); setUnitCost(null); setError(null); onClose(); } }}
      size="md" title={tool ? `شراء ${tool.name}` : ''} description="كمية جديدة من برّه الموردين، المبلغ بيخرج من الدرج."
      footer={<><Button disabled={save.isPending} onClick={submit}>{save.isPending ? 'جارٍ الحفظ…' : 'شراء وخصم من الدرج'}</Button><Button variant="outline" onClick={onClose}>إلغاء</Button></>}>
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <Field label="الكمية" htmlFor="buy-tool-qty"><Input id="buy-tool-qty" inputMode="numeric" dir="ltr" className="text-right" value={quantity} onChange={(e) => setQuantity(e.target.value)} /></Field>
          <Field label="سعر الوحدة (ج.م)" htmlFor="buy-tool-cost"><MoneyInput id="buy-tool-cost" value={unitCost} onChange={setUnitCost} /></Field>
        </div>
        <div className="rounded-lg bg-primary-soft/50 p-3 text-sm">
          <div className="flex items-center justify-between"><span className="text-muted">الإجمالي</span><strong>{formatEgp(total)}</strong></div>
          <div className="mt-1 flex items-center justify-between text-xs"><span className="text-muted">رصيد الدرج بعد العملية</span><span className={balance - total < 0 ? 'font-bold text-danger' : 'font-bold'}>{formatEgp(balance - total)}</span></div>
        </div>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      </div>
    </DialogShell>
  );
}
