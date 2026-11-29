import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { WizardShell } from '@/components/ui/wizard';
import { Input, Textarea } from '@/components/ui/input';
import { targetInfo, wizardKeyAction } from '@/lib/wizardKeys';
import type { PartyKind } from '@/lib/partyMode';

export interface PartyBody { name: string; phone: string | null; notes: string | null }

const TEXT = {
  customer: { title: 'عميل جديد', nameHeading: 'اسم العميل', nameHint: 'اكتب اسم العميل', nameRequired: 'اسم العميل مطلوب', notesHint: 'اختياري: أي حاجة تفيد عن العميل', save: 'إضافة العميل', id: 'cu' },
  supplier: { title: 'مورد جديد', nameHeading: 'اسم المورد', nameHint: 'اكتب اسم المورد', nameRequired: 'اسم المورد مطلوب', notesHint: 'اختياري: أي حاجة تفيد عن المورد', save: 'إضافة المورد', id: 'su' },
} as const;
const STEPS = ['الاسم', 'رقم الهاتف', 'ملاحظات'] as const;

/**
 * «عميل جديد» / «مورد جديد» step by step: name, phone, notes (one field per step). Enter = Next; on the notes step Enter saves and Shift+Enter is a new line.
 * The same checks as the classic form (name required; the server refuses a phone number that belongs to someone else). The classic form stays one click away.
 */
export function PartyWizard({ kind, onOpenChange, onUseClassic, onSave, saving, error }: {
  kind: PartyKind; onOpenChange: (o: boolean) => void; onUseClassic: () => void; onSave: (body: PartyBody) => void; saving: boolean; error?: Error | null;
}) {
  const T = TEXT[kind];
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [nameError, setNameError] = useState('');
  const [phoneError, setPhoneError] = useState('');
  const busy = useRef(false);
  const last = step === STEPS.length - 1;

  // a refused save (e.g. the phone number is registered for someone else) takes the owner to the field that caused it
  useEffect(() => { if (!saving) busy.current = false; }, [saving]);
  useEffect(() => {
    if (error && /هاتف|رقم/.test(error.message)) { setStep(1); setPhoneError(error.message); }
  }, [error]);

  const next = () => {
    if (step === 0 && !name.trim()) { setNameError(T.nameRequired); return; }
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  };
  const submit = () => {
    if (busy.current || saving) return;
    if (!name.trim()) { setStep(0); setNameError(T.nameRequired); return; }
    busy.current = true;
    onSave({ name: name.trim(), phone: phone.trim() || null, notes: notes.trim() || null });
  };
  const onKeyDownCapture = (e: ReactKeyboardEvent) => {
    const a = wizardKeyAction(e.nativeEvent, targetInfo(e.target), last, true);
    if (a === 'none') return;
    e.preventDefault(); e.stopPropagation();
    if (a === 'save') submit(); else if (a === 'next') next();
  };

  return (
    <WizardShell
      open onOpenChange={(o) => { if (!o && !saving) onOpenChange(false); }} title={T.title} steps={STEPS} step={step}
      onNext={last ? submit : next} onBack={() => setStep((s) => Math.max(s - 1, 0))} onCancel={() => onOpenChange(false)}
      nextLabel={last ? T.save : 'التالي'} nextBusy={saving} canGoBack={step > 0} onKeyDownCapture={onKeyDownCapture}
      headerExtra={!saving ? <button type="button" onClick={onUseClassic} className="text-xs font-semibold text-primary hover:underline">النموذج القديم</button> : undefined}
    >
      {step === 0 && (
        <div className="space-y-4">
          <div><h2 className="text-lg font-bold">{T.nameHeading}</h2><p className="mt-0.5 text-sm text-muted">{T.nameHint}</p></div>
          <div>
            <Input key="name" id={`${T.id}-w-name`} aria-label={T.nameHeading} autoFocus className="h-12 text-base" value={name} aria-invalid={!!nameError}
              onChange={(e) => { setName(e.target.value); setNameError(''); }} />
            {nameError && <p role="alert" className="mt-1 text-xs text-danger">{nameError}</p>}
          </div>
        </div>
      )}
      {step === 1 && (
        <div className="space-y-4">
          <div><h2 className="text-lg font-bold">رقم الهاتف</h2><p className="mt-0.5 text-sm text-muted">اختياري. اتركه فاضي لو مش متاح</p></div>
          <div>
            <Input key="phone" id={`${T.id}-w-phone`} aria-label="رقم الهاتف" autoFocus dir="ltr" className="h-12 text-right text-base" inputMode="tel" value={phone} aria-invalid={!!phoneError}
              onChange={(e) => { setPhone(e.target.value); setPhoneError(''); }} />
            {phoneError && <p role="alert" className="mt-1 text-xs text-danger">{phoneError}</p>}
          </div>
        </div>
      )}
      {step === 2 && (
        <div className="space-y-4">
          <div><h2 className="text-lg font-bold">ملاحظات</h2><p className="mt-0.5 text-sm text-muted">{T.notesHint}. Enter للحفظ، وShift+Enter لسطر جديد</p></div>
          <Textarea key="notes" id={`${T.id}-w-notes`} aria-label="ملاحظات" autoFocus rows={5} data-wizard-enter="plain" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
      )}
    </WizardShell>
  );
}
