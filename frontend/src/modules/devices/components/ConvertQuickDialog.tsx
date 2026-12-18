import type { RepairDetails } from '@shared/types/repairs';
import { Wrench } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { customersApi } from '@/api/customers';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { formatEgp } from '@/lib/money';
import { useConvertQuick } from '../hooks/useRepairs';
import { MIN_PHONE_DIGITS, phoneDigits, QUICK_CUSTOMER_NAME } from '../lib/quickForm';
import { userErrorText } from '@/lib/userError';

/**
 * «طياري» → regular repair. The part stays consumed once and what was paid becomes an advance: only the missing details are asked
 * for (the problem, the device name, and the customer's name / phone when the job was booked on «عميل طياري»).
 */
export function ConvertQuickDialog({ details, open, onOpenChange, onConverted }: {
  details: RepairDetails; open: boolean; onOpenChange: (o: boolean) => void; onConverted: () => void;
}) {
  const { repair, customer } = details;
  const anonymous = !customer || customer.name === QUICK_CUSTOMER_NAME;
  const needsPhone = anonymous || !customer?.phone;
  const [f, setF] = useState({ problem: repair.problem ?? '', deviceModel: repair.deviceModel ?? '', name: anonymous ? '' : customer?.name ?? '', phone: customer?.phone ?? '' });
  const [showErrors, setShowErrors] = useState(false);
  const qc = useQueryClient();
  const convert = useConvertQuick(repair.id, () => { toast.success(`تم ترحيل ${repair.deviceCode} لصيانة عادية`); onOpenChange(false); onConverted(); });

  const errors: Record<string, string> = {};
  if (anonymous && !f.name.trim()) errors.name = 'اسم العميل مطلوب';
  if (needsPhone && phoneDigits(f.phone).length < MIN_PHONE_DIGITS) errors.phone = 'رقم التليفون مطلوب';
  const err = (k: string): string | undefined => (showErrors ? errors[k] : undefined);

  const submit = async () => {
    setShowErrors(true);
    if (Object.keys(errors).length) { toast.error(Object.values(errors)[0]!); return; }
    if (convert.isPending) return;
    const phone = phoneDigits(f.phone) || f.phone.trim();
    try {
      // a known customer who just lacks a number gets it on HIS record (a new customer would duplicate him)
      if (!anonymous && needsPhone && customer) { await customersApi.update(customer.id, { phone }); void qc.invalidateQueries({ queryKey: ['customers'] }); }
      convert.mutate({
        problem: f.problem.trim() || null,
        deviceModel: f.deviceModel.trim() || null,
        ...(anonymous ? { customer: { name: f.name.trim(), ...(phone ? { phone } : {}) } } : {}),
      });
    } catch (e) { toast.error(userErrorText(e, 'تعذّر حفظ رقم العميل')); }
  };

  return (
    <DialogShell
      saveKey
      open={open} onOpenChange={onOpenChange} size="md"
      title={<span className="flex items-center gap-2"><Wrench size={18} aria-hidden="true" />ترحيل لصيانة عادية</span>}
      description={`${repair.deviceCode} ستعود «قيد الصيانة» بالرقم نفسه`}
      footer={<>
        <Button onClick={() => void submit()} disabled={convert.isPending}>{convert.isPending ? 'جارٍ الترحيل…' : 'ترحيل'}</Button>
        <Button variant="outline" onClick={() => onOpenChange(false)}>إلغاء</Button>
      </>}
    >
      <form className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <p className="rounded-lg bg-info-soft px-3 py-2 text-sm text-info">
          لن تُخصم القطعة من المخزون مرة أخرى{repair.paidTotal > 0 ? `، والمدفوع ${formatEgp(repair.paidTotal)} يبقى دفعة مقدمة` : ''}. المتبقي: {formatEgp(repair.remaining)}.
        </p>
        <Field label="العطل" htmlFor="cv-problem"><Input id="cv-problem" autoFocus value={f.problem} onChange={(e) => setF({ ...f, problem: e.target.value })} /></Field>
        <Field label="موديل الجهاز" htmlFor="cv-model"><Input id="cv-model" value={f.deviceModel} onChange={(e) => setF({ ...f, deviceModel: e.target.value })} /></Field>
        {needsPhone && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="اسم العميل" htmlFor="cv-name" required error={err('name')}>
              <Input id="cv-name" readOnly={!anonymous} aria-invalid={!!err('name')} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
            </Field>
            <Field label="رقم التليفون" htmlFor="cv-phone" required error={err('phone')}>
              <Input id="cv-phone" dir="ltr" inputMode="tel" className="text-right" aria-invalid={!!err('phone')} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
            </Field>
          </div>
        )}
      </form>
    </DialogShell>
  );
}
