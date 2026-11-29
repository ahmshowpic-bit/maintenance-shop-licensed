import type { CustomerRow } from '@shared/types/parties';
import { useState } from 'react';
import { toast } from 'sonner';
import { customersApi } from '@/api/customers';
import { Button } from '@/components/ui/button';
import { PartyWizard, type PartyBody } from '@/components/PartyWizard';
import { getPartyMode, setPartyMode } from '@/lib/partyMode';
import { DialogShell } from '@/components/ui/dialog';
import { Field, Input, Textarea } from '@/components/ui/input';
import { useCustomerWrite } from '../hooks/useCustomers';

/** Create (customer = null) or edit. A phone number can belong to one customer only (the server checks, digits-only). */
export function CustomerFormDialog({ open, onOpenChange, customer }: { open: boolean; onOpenChange: (o: boolean) => void; customer: CustomerRow | null }) {
  return open ? <Chooser key={customer?.id ?? 'new'} onOpenChange={onOpenChange} customer={customer} /> : null;
}

/** Creating opens the step-by-step wizard (remembered choice); editing, and the «النموذج القديم» button, use the classic single form. */
function Chooser({ onOpenChange, customer }: { onOpenChange: (o: boolean) => void; customer: CustomerRow | null }) {
  const [classic, setClassic] = useState(() => customer !== null || getPartyMode('customer') === 'classic');
  if (!classic) return <Wizard onOpenChange={onOpenChange} onUseClassic={() => { setPartyMode('customer', 'classic'); setClassic(true); }} />;
  return <Inner onOpenChange={onOpenChange} customer={customer} onUseWizard={customer === null ? () => { setPartyMode('customer', 'wizard'); setClassic(false); } : undefined} />;
}

function Wizard({ onOpenChange, onUseClassic }: { onOpenChange: (o: boolean) => void; onUseClassic: () => void }) {
  const save = useCustomerWrite(
    (body: PartyBody) => customersApi.create(body),
    (r) => { toast.success(`تمت إضافة «${r.name}»`); onOpenChange(false); },
  );
  return <PartyWizard kind="customer" onOpenChange={onOpenChange} onUseClassic={onUseClassic} onSave={(b) => save.mutate(b)} saving={save.isPending} error={save.error as Error | null} />;
}

function Inner({ onOpenChange, customer, onUseWizard }: { onOpenChange: (o: boolean) => void; customer: CustomerRow | null; onUseWizard?: () => void }) {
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
        {onUseWizard && <button type="button" onClick={onUseWizard} className="text-xs font-semibold text-primary hover:underline">فتح الإضافة خطوة بخطوة</button>}
        <Field label="الاسم" htmlFor="cu-name" required error={error || undefined}>
          <Input id="cu-name" autoFocus value={name} aria-invalid={!!error} onChange={(e) => { setName(e.target.value); setError(''); }} />
        </Field>
        <Field label="رقم الهاتف" htmlFor="cu-phone"><Input id="cu-phone" dir="ltr" className="text-right" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
        <Field label="ملاحظات" htmlFor="cu-notes"><Textarea id="cu-notes" value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      </div>
    </DialogShell>
  );
}
