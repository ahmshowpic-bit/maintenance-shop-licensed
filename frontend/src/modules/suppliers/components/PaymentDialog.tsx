import type { SupplierRow } from '@shared/types/parties';
import { useState } from 'react';
import { toast } from 'sonner';
import { suppliersApi } from '@/api/suppliers';
import { MoneyInput } from '@/components/MoneyInput';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { formatEgp, type Piastres } from '@/lib/money';
import { useSupplierWrite } from '../hooks/useSuppliers';

/** Pay a supplier: the amount closes the oldest unpaid invoices first, and leaves capital. */
export function PaymentDialog({ supplier, onClose }: { supplier: SupplierRow | null; onClose: () => void }) {
  return supplier ? <Inner key={supplier.id} supplier={supplier} onClose={onClose} /> : null;
}

function Inner({ supplier, onClose }: { supplier: SupplierRow; onClose: () => void }) {
  const [amount, setAmount] = useState<Piastres | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const debt = supplier.outstanding;

  const pay = useSupplierWrite((a: Piastres) => suppliersApi.pay(supplier.id, { amount: a, note: note.trim() || null }), (r) => {
    toast.success(`تم سداد ${formatEgp(r.payment.amount)}${r.outstanding > 0 ? ` — المتبقي ${formatEgp(r.outstanding)}` : ' — تم سداد كل المديونية'}`);
    onClose();
  });
  const submit = () => {
    if (amount === null || amount <= 0) return setError('أدخل مبلغاً أكبر من صفر');
    if (amount > debt) return setError(`المبلغ أكبر من المديونية (${formatEgp(debt)})`);
    pay.mutate(amount);
  };

  return (
    <DialogShell enterSubmits
      open onOpenChange={(o) => !o && onClose()} size="md" title={`سداد: ${supplier.name}`} description={debt > 0 ? `المديونية الحالية ${formatEgp(debt)}` : 'لا توجد مديونية على هذا المورد'}
      footer={<>
        <Button disabled={pay.isPending || debt === 0} onClick={submit}>{pay.isPending ? 'جارٍ الحفظ…' : 'تأكيد السداد'}</Button>
        <Button variant="outline" onClick={onClose}>إلغاء</Button>
      </>}
    >
      <div className="space-y-4">
        <Field label="المبلغ (ج.م)" htmlFor="pa-amount" required error={error || undefined}>
          <div className="flex gap-2">
            <MoneyInput id="pa-amount" value={amount} onChange={(v) => { setAmount(v); setError(''); }} />
            <Button variant="outline" disabled={debt === 0} onClick={() => { setAmount(debt); setError(''); }}>كل المديونية</Button>
          </div>
        </Field>
        <Field label="ملاحظة" htmlFor="pa-note"><Input id="pa-note" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        {amount !== null && amount > 0 && amount <= debt && (
          <p className="rounded-lg bg-primary-soft p-3 text-sm text-primary">سيُخصم {formatEgp(amount)} من الدرج، وتبقى المديونية {formatEgp(debt - amount)}.</p>
        )}
      </div>
    </DialogShell>
  );
}
