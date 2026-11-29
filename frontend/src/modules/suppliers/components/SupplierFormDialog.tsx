import type { SupplierRow } from '@shared/types/parties';
import { useState } from 'react';
import { toast } from 'sonner';
import { suppliersApi } from '@/api/suppliers';
import { Button } from '@/components/ui/button';
import { PartyWizard, type PartyBody } from '@/components/PartyWizard';
import { DialogShell } from '@/components/ui/dialog';
import { Field, Input, Textarea } from '@/components/ui/input';
import { useSupplierWrite } from '../hooks/useSuppliers';

export function SupplierFormDialog({ open, onOpenChange, supplier }: { open: boolean; onOpenChange: (o: boolean) => void; supplier: SupplierRow | null }) {
  return open ? <Chooser key={supplier?.id ?? 'new'} onOpenChange={onOpenChange} supplier={supplier} /> : null;
}

/** Creating always opens the step-by-step wizard; editing uses the single form. */
function Chooser({ onOpenChange, supplier }: { onOpenChange: (o: boolean) => void; supplier: SupplierRow | null }) {
  if (supplier === null) return <Wizard onOpenChange={onOpenChange} />;
  return <Inner onOpenChange={onOpenChange} supplier={supplier} />;
}

function Wizard({ onOpenChange }: { onOpenChange: (o: boolean) => void }) {
  const save = useSupplierWrite(
    (body: PartyBody) => suppliersApi.create(body),
    (r) => { toast.success(`تمت إضافة «${r.name}»`); onOpenChange(false); },
  );
  return <PartyWizard kind="supplier" onOpenChange={onOpenChange} onSave={(b) => save.mutate(b)} saving={save.isPending} error={save.error as Error | null} />;
}

function Inner({ onOpenChange, supplier }: { onOpenChange: (o: boolean) => void; supplier: SupplierRow | null }) {
  const editing = supplier !== null;
  const [name, setName] = useState(supplier?.name ?? '');
  const [phone, setPhone] = useState(supplier?.phone ?? '');
  const [notes, setNotes] = useState(supplier?.notes ?? '');
  const [error, setError] = useState('');

  const save = useSupplierWrite(
    () => { const body = { name: name.trim(), phone: phone.trim() || null, notes: notes.trim() || null }; return editing ? suppliersApi.update(supplier.id, body) : suppliersApi.create(body); },
    (r) => { toast.success(editing ? `تم تعديل «${r.name}»` : `تمت إضافة «${r.name}»`); onOpenChange(false); },
  );
  const submit = () => { if (!name.trim()) return setError('اسم المورد مطلوب'); save.mutate(undefined); };

  return (
    <DialogShell enterSubmits
      open onOpenChange={onOpenChange} size="md" title={editing ? `تعديل: ${supplier.name}` : 'مورد جديد'}
      footer={<>
        <Button disabled={save.isPending} onClick={submit}>{save.isPending ? 'جارٍ الحفظ…' : editing ? 'حفظ التعديلات' : 'إضافة المورد'}</Button>
        <Button variant="outline" onClick={() => onOpenChange(false)}>إلغاء</Button>
      </>}
    >
      <div className="space-y-4">
        <Field label="اسم المورد" htmlFor="su-name" required error={error || undefined}>
          <Input id="su-name" autoFocus value={name} aria-invalid={!!error} onChange={(e) => { setName(e.target.value); setError(''); }} />
        </Field>
        <Field label="رقم الهاتف" htmlFor="su-phone"><Input id="su-phone" dir="ltr" className="text-right" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
        <Field label="ملاحظات" htmlFor="su-notes"><Textarea id="su-notes" value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      </div>
    </DialogShell>
  );
}
