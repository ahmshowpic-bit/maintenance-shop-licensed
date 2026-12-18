import type { RepairDetails } from '@shared/types/repairs';
import { Pencil } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { customersApi } from '@/api/customers';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { useRepairActions } from '../hooks/useRepairs';
import { MIN_PHONE_DIGITS, phoneDigits, QUICK_CUSTOMER_NAME } from '../lib/quickForm';
import { userErrorText } from '@/lib/userError';

/**
 * For a «طياري» that was booked without a customer: add his name / number later (he came back, or the owner remembered).
 * It moves THIS job to that customer; the shared «عميل طياري» record is never edited, so other anonymous jobs are not affected.
 */
export function QuickCustomerPanel({ details }: { details: RepairDetails }) {
  const { repair, customer } = details;
  const { updateInfo } = useRepairActions(repair.id);
  const qc = useQueryClient();
  const [edit, setEdit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ name: '', phone: '' });
  const anonymous = !customer || customer.name === QUICK_CUSTOMER_NAME;
  if (!anonymous && customer?.phone) return null;     // nothing missing

  const save = async () => {
    const name = f.name.trim(), phone = phoneDigits(f.phone);
    if (!name) { toast.error('اسم العميل مطلوب.'); return; }
    if (phone.length < MIN_PHONE_DIGITS) { toast.error('رقم الهاتف غير صالح.'); return; }
    if (anonymous) { updateInfo.mutate({ customer: { name, phone } }, { onSuccess: () => setEdit(false) }); return; }
    // a known customer who only lacks a number: put it on his own record (a new customer would duplicate him)
    setBusy(true);
    try {
      await customersApi.update(customer!.id, { phone });
      await qc.invalidateQueries({ queryKey: ['repairs'] });
      void qc.invalidateQueries({ queryKey: ['customers'] });
      setEdit(false);
    } catch (e) { toast.error(userErrorText(e, 'تعذّر حفظ الرقم')); }
    finally { setBusy(false); }
  };

  return (
    <section aria-label="بيانات العميل" className="space-y-2 rounded-lg border border-dashed border-warning/60 bg-warning-soft/40 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-bold text-warning">{anonymous ? 'العميل غير معروف' : 'لا يوجد رقم هاتف للعميل'}</span>
        {!edit && <Button size="sm" variant="ghost" onClick={() => { setF({ name: anonymous ? '' : customer?.name ?? '', phone: '' }); setEdit(true); }}><Pencil size={14} />{anonymous ? 'إضافة الاسم والرقم' : 'إضافة الرقم'}</Button>}
      </div>
      {edit && (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="اسم العميل" htmlFor="qc-name"><Input id="qc-name" autoFocus readOnly={!anonymous} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
            <Field label="رقم التليفون" htmlFor="qc-phone"><Input id="qc-phone" dir="ltr" inputMode="tel" className="text-right" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
          </div>
          <div className="flex gap-2">
            <Button size="sm" disabled={updateInfo.isPending || busy} onClick={() => void save()}>حفظ</Button>
            <Button size="sm" variant="outline" onClick={() => setEdit(false)}>إلغاء</Button>
          </div>
        </div>
      )}
    </section>
  );
}
