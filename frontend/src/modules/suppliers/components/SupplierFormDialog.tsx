import type { SupplierRow } from '@shared/types/parties';
import { useState } from 'react';
import { toast } from 'sonner';
import { suppliersApi } from '@/api/suppliers';
import { Button } from '@/components/ui/button';
import { PartyWizard, type PartyBody } from '@/components/PartyWizard';
import { getPartyMode, setPartyMode } from '@/lib/partyMode';
import { DialogShell } from '@/components/ui/dialog';
import { Field, Input, Textarea } from '@/components/ui/input';
import { useSupplierWrite } from '../hooks/useSuppliers';

export function SupplierFormDialog({ open, onOpenChange, supplier }: { open: boolean; onOpenChange: (o: boolean) => void; supplier: SupplierRow | null }) {
  return open ? <Chooser key={supplier?.id ?? 'new'} onOpenChange={onOpenChange} supplier={supplier} /> : null;
}

/** Creating opens the step-by-step wizard (remembered choice); editing, and the «النموذج القديم» button, use the classic single form. */
function Chooser({ onOpenChange, supplier }: { onOpenChange: (o: boolean) => void; supplier: SupplierRow | null }) {
  const [classic, setClassic] = useState(() => supplier !== null || getPartyMode('supplier') === 'classic');
  if (!classic) return <Wizard onOpenChange={onOpenChange} onUseClassic={() => { setPartyMode('supplier', 'classic'); setClassic(true); }} />;
  return <Inner onOpenChange={onOpenChange} supplier={supplier} onUseWizard={supplier === null ? () => { setPartyMode('supplier', 'wizard'); setClassic(false); } : undefined} />;
}

function Wizard({ onOpenChange, onUseClassic }: { onOpenChange: (o: boolean) => void; onUseClassic: () => void }) {
  const save = useSupplierWrite(
    (body: PartyBody) => suppliersApi.create(body),
    (r) => { toast.success(`تمت إضافة «${r.name}»`); onOpenChange(false); },
  );
  return <PartyWizard kind="supplier" onOpenChange={onOpenChange} onUseClassic={onUseClassic} onSave={(b) => save.mutate(b)} saving={save.isPending} error={save.error as Error | null} />;
}

function Inner({ onOpenChange, supplier, onUseWizard }: { onOpenChange: (o: boolean) => void; supplier: SupplierRow | null; onUseWizard?: () => void }) {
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
        {onUseWizard && <button type="button" onClick={onUseWizard} className="text-xs font-semibold text-primary hover:underline">فتح الإضافة خطوة بخطوة</button>}
        <Field label="اسم المورد" htmlFor="su-name" required error={error || undefined}>
          <Input id="su-name" autoFocus value={name} aria-invalid={!!error} onChange={(e) => { setName(e.target.value); setError(''); }} />
        </Field>
        <Field label="رقم الهاتف" htmlFor="su-phone"><Input id="su-phone" dir="ltr" className="text-right" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
        <Field label="ملاحظات" htmlFor="su-notes"><Textarea id="su-notes" value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      </div>
    </DialogShell>
  );
}
