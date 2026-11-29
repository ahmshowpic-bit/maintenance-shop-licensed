import { isSaveKey } from '@/lib/hotkeys';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ClipboardPaste } from 'lucide-react';
import { toast } from 'sonner';
import { customersApi } from '@/api/customers';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { cn } from '@/lib/cn';
import { pasteText } from '@/lib/clipboard';
import { Field, Input, Textarea } from '@/components/ui/input';
import type { CreateRepairInput, CustomerBrief } from '@shared/types/repairs';
import { useDebounced } from '../hooks/useDebounced';
import { useCreateRepair } from '../hooks/useRepairs';

/** Receiving a device: who, which device, what the customer says is wrong. Parts, labor and money are added later from the repair's details. */
interface IntakeForm { phone: string; name: string; deviceModel: string; problem: string; notes: string }
const emptyIntake = (): IntakeForm => ({ phone: '', name: '', deviceModel: '', problem: '', notes: '' });

/** "٠١١٤٥…" → "01145…" and keep digits only, the same way the server compares phones. */
const phoneDigits = (s: string): string => s.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/\D/g, '');
const MIN_LOOKUP_DIGITS = 8;

/** Ready-made faults: one tap adds it to the box, tapping again removes it. The box stays free text (several faults are joined with « + »). */
const COMMON_PROBLEMS = ['شاشة', 'بطارية', 'مش بيشحن', 'سوكت', 'مايك', 'سماعة المكالمات', 'صوت (سبيكر)', 'سوفت وير', 'فورمات', 'تعليق / بطء', 'ماء / رطوبة', 'كاميرا', 'ويفي / شبكة', 'بصمة', 'لا يعمل'];
const SEP = ' + ';
const splitProblems = (s: string): string[] => s.split(/\s*[+،,]\s*/).map((x) => x.trim()).filter(Boolean);

export function NewRepairDialog({ open, onOpenChange, onCreated, customer = null, onUseWizard }: {
  /** switch to the step-by-step wizard */ onUseWizard?: () => void;
  /** a known customer to start from (the device fields stay empty) */ customer?: CustomerBrief | null;
  open: boolean; onOpenChange: (o: boolean) => void; onCreated: (repairId: number, deviceCode: string, info?: { model: string | null; customer: string | null }) => void;
}) {
  const [form, setForm] = useState<IntakeForm>(emptyIntake);
  const [showErrors, setShowErrors] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
  /** The name currently in the box was filled by the phone lookup (so it may be replaced / cleared when the phone changes). */
  const [autoName, setAutoName] = useState<string | null>(null);
  /** The customer this form was started for («جهاز جديد لنفس العميل»). It stays linked by id until the owner changes the phone or the name. */
  const [linked, setLinked] = useState<CustomerBrief | null>(null);

  const create = useCreateRepair((d) => {
    toast.success(`تم تسجيل استلام الجهاز ${d.repair.deviceCode}`);
    setForm(emptyIntake()); setAutoName(null); setLinked(null); setShowErrors(false); setShowNotes(false);
    onOpenChange(false);
    onCreated(d.repair.id, d.repair.deviceCode, { model: d.repair.deviceModel, customer: d.customer?.name ?? null });
  });

  // opening for a known customer fills who; opening normally after that starts from a clean form
  useEffect(() => {
    if (!open) return;
    if (customer) { setForm({ ...emptyIntake(), phone: customer.phone ?? '', name: customer.name }); setLinked(customer); setAutoName(null); setShowErrors(false); setShowNotes(false); }
    else if (linked) { setForm(emptyIntake()); setLinked(null); setAutoName(null); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const digits = phoneDigits(form.phone);
  const debouncedDigits = useDebounced(digits, 250);
  const lookup = useQuery({
    queryKey: ['customers', 'phone-lookup', debouncedDigits],
    queryFn: () => customersApi.list({ q: debouncedDigits, pageSize: 10 }),
    enabled: open && debouncedDigits.length >= MIN_LOOKUP_DIGITS,
  });
  // only a customer whose WHOLE number equals the typed one counts (a partial number must never link anybody)
  const match = digits.length >= MIN_LOOKUP_DIGITS && digits === debouncedDigits
    ? lookup.data?.rows.find((c) => phoneDigits(c.phone ?? '') === digits) ?? null
    : null;

  const linkedIntact = !!linked && form.name === linked.name && digits === phoneDigits(linked.phone ?? '');
  const otherCustomer = () => { setLinked(null); setAutoName(null); setForm((f) => ({ ...f, phone: '', name: '' })); document.getElementById('nr-phone')?.focus(); };

  useEffect(() => {
    if (linkedIntact) return;
    if (match) {
      if (form.name !== match.name) { setAutoName(match.name); setForm((f) => ({ ...f, name: match.name })); }
    } else if (autoName !== null) {
      // the number no longer belongs to a known customer: take back the name we filled, keep anything the owner typed himself
      setForm((f) => (f.name === autoName ? { ...f, name: '' } : f));
      setAutoName(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [match?.id]);

  const pastePhone = async () => {
    const text = await pasteText();
    if (text === null) { toast.error('تعذّر قراءة الحافظة، اضغط Ctrl+V'); return; }
    const pasted = phoneDigits(text);
    if (!pasted) { toast.info('الحافظة مفيهاش رقم'); return; }
    setForm((f) => ({ ...f, phone: pasted }));
    document.getElementById('nr-phone')?.focus();
  };
  const toggleProblem = (p: string) => setForm((f) => {
    const parts = splitProblems(f.problem);
    const next = parts.includes(p) ? parts.filter((x) => x !== p) : [...parts, p];
    return { ...f, problem: next.join(SEP) };
  });
  const chosenProblems = splitProblems(form.problem);

  const set = <K extends keyof IntakeForm>(k: K, v: IntakeForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  const nameError = showErrors && !form.name.trim() ? 'اسم العميل مطلوب' : undefined;

  const submit = () => {
    setShowErrors(true);
    if (!form.name.trim()) { toast.error('اسم العميل مطلوب'); return; }
    if (digits.length >= MIN_LOOKUP_DIGITS && digits === debouncedDigits && lookup.isFetching) { toast.info('لحظة، جارٍ البحث عن رقم الهاتف…'); return; }
    const phone = form.phone.trim() ? digits || form.phone.trim() : '';
    const payload: CreateRepairInput = {
      customer: linkedIntact && linked ? { id: linked.id } : match ? { id: match.id } : { name: form.name.trim(), ...(phone ? { phone } : {}) },
      deviceType: 'موبايل',
      deviceModel: form.deviceModel.trim() || null,
      problem: form.problem.trim() || null,
      status: 'in_repair',
      notes: form.notes.trim() || null,
    };
    create.mutate(payload);
  };

  return (
    <DialogShell
      open={open} onOpenChange={onOpenChange} size="lg" title="استلام جهاز جديد" description={linkedIntact && linked ? `جهاز جديد للعميل ${linked.name}: اكتب الجهاز والعطل فقط` : 'تُسجَّل بحالة «قيد الإصلاح». القطع والأجرة والدفعات تُضاف لاحقاً من تفاصيل العملية'}
      footer={<>
        <Button onClick={submit} disabled={create.isPending}>{create.isPending ? 'جارٍ الحفظ…' : 'حفظ العملية'}</Button>
        <Button variant="outline" onClick={() => onOpenChange(false)}>إلغاء</Button>
        {onUseWizard && <Button variant="ghost" onClick={() => { onOpenChange(false); onUseWizard(); }}>المعالج خطوة بخطوة</Button>}
      </>}
    >
      <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); submit(); }} onKeyDownCapture={(e) => { if (isSaveKey(e.nativeEvent)) { e.preventDefault(); e.stopPropagation(); submit(); } }} noValidate>
        <section className="grid gap-4 sm:grid-cols-2" aria-label="العميل">
          <Field label="رقم الهاتف" htmlFor="nr-phone"
            hint={match || linkedIntact ? undefined : 'اكتب الرقم أولاً: لو العميل مسجَّل يظهر اسمه تلقائياً'}>
            <div className="flex gap-2">
              <Input id="nr-phone" autoFocus={!customer} dir="ltr" inputMode="tel" className="text-right" value={form.phone} onChange={(e) => set('phone', e.target.value)} />
              <Button type="button" variant="outline" onClick={pastePhone} title="لصق الرقم المنسوخ" aria-label="لصق الرقم المنسوخ" className="shrink-0 gap-1.5">
                <ClipboardPaste className="size-4" aria-hidden />لصق
              </Button>
            </div>
          </Field>
          <Field label="اسم العميل" htmlFor="nr-name" required error={nameError}>
            <Input id="nr-name" aria-invalid={!!nameError} readOnly={!!match || linkedIntact} value={form.name} onChange={(e) => set('name', e.target.value)} />
            {linkedIntact && <button type="button" onClick={otherCustomer} className="text-xs font-semibold text-primary hover:underline">عميل آخر؟</button>}
          </Field>
        </section>

        <section className="grid gap-4 sm:grid-cols-2" aria-label="الجهاز">
          <Field label="موديل الجهاز" htmlFor="nr-model"><Input id="nr-model" autoFocus={!!customer} value={form.deviceModel} onChange={(e) => set('deviceModel', e.target.value)} /></Field>
          <Field label="العطل (اختياري)" htmlFor="nr-problem" hint="اختار من الجاهز أو اكتب بنفسك. ممكن يتحدد بعد الفحص">
            <Input id="nr-problem" value={form.problem} onChange={(e) => set('problem', e.target.value)} />
            <div aria-label="أعطال شائعة" className="flex flex-wrap gap-1.5">
              {COMMON_PROBLEMS.map((p) => {
                const on = chosenProblems.includes(p);
                return (
                  <button key={p} type="button" aria-pressed={on} onClick={() => toggleProblem(p)}
                    className={cn('rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors',
                      on ? 'border-primary bg-primary text-white' : 'border-border bg-card text-foreground hover:border-primary/60 hover:bg-primary-soft/50')}
                  >{p}</button>
                );
              })}
            </div>
          </Field>
        </section>

        {showNotes ? (
          <Field label="ملاحظات" htmlFor="nr-notes"><Textarea id="nr-notes" rows={2} autoFocus value={form.notes} onChange={(e) => set('notes', e.target.value)} /></Field>
        ) : (
          <button type="button" onClick={() => setShowNotes(true)} className="text-sm font-semibold text-primary hover:underline">+ إضافة ملاحظة</button>
        )}
      </form>
    </DialogShell>
  );
}
