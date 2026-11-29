import type { CustomerRow } from '@shared/types/parties';
import { useState } from 'react';
import { toast } from 'sonner';
import { customersApi } from '@/api/customers';
import { Button } from '@/components/ui/button';
import { PartyWizard, type PartyBody } from '@/components/PartyWizard';
import { DialogShell } from '@/components/ui/dialog';
import { Field, Input, Textarea } from '@/components/ui/input';
import { useCustomerWrite } from '../hooks/useCustomers';

/** Create (customer = null) or edit. A phone number can belong to one customer only (the server checks, digits-only). */
export function CustomerFormDialog({ open, onOpenChange, customer }: { open: boolean; onOpenChange: (o: boolean) => void; customer: CustomerRow | null }) {
  return open ? <Chooser key={customer?.id ?? 'new'} onOpenChange={onOpenChange} customer={customer} /> : null;
}

/** Creating always opens the step-by-step wizard; editing uses the single form. */
function Chooser({ onOpenChange, customer }: { onOpenChange: (o: boolean) => void; customer: CustomerRow | null }) {
  if (customer === null) return <Wizard onOpenChange={onOpenChange} />;
  return <Inner onOpenChange={onOpenChange} customer={customer} />;
}

function Wizard({ onOpenChange }: { onOpenChange: (o: boolean) => void }) {
  const save = useCustomerWrite(
    (body: PartyBody) => customersApi.create(body),
    (r) => { toast.success(`تمت إضافة «${r.name}»`); onOpenChange(false); },
  );
  return <PartyWizard kind="customer" onOpenChange={onOpenChange} onSave={(b) => save.mutate(b)} saving={save.isPending} error={save.error as Error | null} />;
}

function Inner({ onOpenChange, customer }: { onOpenChange: (o: boolean) => void; customer: CustomerRow | null }) {
  const editing = customer !== null;
  const [name, setName] = useState(customer?.name ?? '');
  const [phone, setPhone] = useState(customer?.phone ?? '');
  const [notes, setNotes] = useState(customer?.notes ?? '');
  const [error, setError] = useState('');

  const save = useCustomerWrite(
    () => { const body = { name: name.trim(), phone: phone.trim() || null, notes: notes.trim() || null }; return editing ? customersApi.update(customer.id, body) : customersApi.create(body); },
    (r) => { toast.success(editing ? `تم تعديل «${r.name}»` : `تمت إضافة «${r.name}»`); onOpenChange(false); },
  );
  const submit = () => { if (!name.trim()) return setError('اسم العميل مطلوب'); save.mutate(undefined); };

  return (
    <DialogShell enterSubmits
      open onOpenChange={onOpenChange} size="md" title={editing ? `تعديل: ${customer.name}` : 'عميل جديد'}
      footer={<>
        <Button disabled={save.isPending} onClick={submit}>{save.isPending ? 'جارٍ الحفظ…' : editing ? 'حفظ التعديلات' : 'إضافة العميل'}</Button>
        <Button variant="outline" onClick={() => onOpenChange(false)}>إلغاء</Button>
      </>}
    >
      <div className="space-y-4">
        <Field label="الاسم" htmlFor="cu-name" required error={error || undefined}>
          <Input id="cu-name" autoFocus value={name} aria-invalid={!!error} onChange={(e) => { setName(e.target.value); setError(''); }} />
        </Field>
        <Field label="رقم الهاتف" htmlFor="cu-phone"><Input id="cu-phone" dir="ltr" className="text-right" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
        <Field label="ملاحظات" htmlFor="cu-notes"><Textarea id="cu-notes" value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      </div>
    </DialogShell>
  );
}
