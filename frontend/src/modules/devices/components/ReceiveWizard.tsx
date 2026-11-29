import { useQuery } from '@tanstack/react-query';
import { ClipboardPaste } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { customersApi } from '@/api/customers';
import { MoneyInput } from '@/components/MoneyInput';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/input';
import { WizardShell } from '@/components/ui/wizard';
import { cn } from '@/lib/cn';
import { pasteText } from '@/lib/clipboard';
import { targetInfo, wizardKeyAction } from '@/lib/wizardKeys';
import { formatEgp } from '@/lib/money';
import type { CustomerBrief } from '@shared/types/repairs';
import { useDebounced } from '../hooks/useDebounced';
import { useCreateRepair } from '../hooks/useRepairs';
import {
  applyMatch, COMMON_PROBLEMS, depositOf, findMatch, LOOKUP_DELAY_MS, lookupView, MIN_LOOKUP_DIGITS, MSG, nameLocked, otherCustomer,
  phoneDigits, reviewRows, saveBlock, splitProblems, startStep, STEP_COUNT, STEP_DEPOSIT, STEP_MODEL, STEP_NAME, STEP_NAMES, STEP_PHONE, STEP_PROBLEM, STEP_REVIEW,
  stepError, toggleProblem, toPayload, wizardFor, type WizardState,
} from '../lib/receiveWizard';

const hintCls = 'text-xs text-muted';
const bigField = 'h-12 text-base';

/** «استلام جهاز جديد» step by step (same steps and rules as the Android app). The classic one-page form stays available through «النموذج القديم». */
export function ReceiveWizard({ open, onOpenChange, onCreated, customer = null, onUseClassic }: {
  open: boolean; onOpenChange: (o: boolean) => void; customer?: CustomerBrief | null; onUseClassic?: () => void;
  onCreated: (repairId: number, deviceCode: string, info?: { model: string | null; customer: string | null }) => void;
}) {
  return open ? <Inner key="wizard" onOpenChange={onOpenChange} onCreated={onCreated} customer={customer} onUseClassic={onUseClassic} /> : null;
}

function Inner({ onOpenChange, onCreated, customer, onUseClassic }: {
  onOpenChange: (o: boolean) => void; customer: CustomerBrief | null; onUseClassic: (() => void) | undefined;
  onCreated: (repairId: number, deviceCode: string, info?: { model: string | null; customer: string | null }) => void;
}) {
  const [step, setStep] = useState(() => startStep(customer));
  const [s, setS] = useState<WizardState>(() => wizardFor(customer));
  const [showError, setShowError] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const set = (patch: Partial<WizardState>) => setS((p) => ({ ...p, ...patch }));

  const create = useCreateRepair((d) => {
    toast.success(`تم تسجيل استلام الجهاز ${d.repair.deviceCode}`);
    onOpenChange(false);
    onCreated(d.repair.id, d.repair.deviceCode, { model: d.repair.deviceModel, customer: d.customer?.name ?? null });
  });

  // phone lookup: 8+ digits, 250ms after the last keystroke, exact whole-number match only
  const digits = phoneDigits(s.phone);
  const debounced = useDebounced(digits, LOOKUP_DELAY_MS);
  const lookup = useQuery({
    queryKey: ['customers', 'phone-lookup', debounced],
    queryFn: () => customersApi.list({ q: debounced, pageSize: 10 }),
    enabled: debounced.length >= MIN_LOOKUP_DIGITS,
    staleTime: 0,   // always re-ask the server: a customer created a few seconds ago must be found (the app default is 5s)
  });
  const match = findMatch(digits, debounced, lookup.data?.rows);
  useEffect(() => { setS((p) => applyMatch(p, match)); }, [match?.id]);   // eslint-disable-line react-hooks/exhaustive-deps
  const view = lookupView({ s, match, debounced, fetching: lookup.isFetching, failed: lookup.isError });
  const locked = nameLocked(s, match);

  // focus the field of the step we are on
  useEffect(() => {
    const id = ['rw-phone', 'rw-name', 'rw-model', 'rw-problem', 'rw-deposit'][step];
    const t = setTimeout(() => {
      if (!id) { document.querySelector<HTMLElement>('[data-testid="wizard-next"]')?.focus(); return; }   // review: focus the save button so Ctrl+Enter works at once
      const el = document.getElementById(id) as HTMLInputElement | null; if (el && !el.readOnly) el.focus();
    }, 40);
    return () => clearTimeout(t);
  }, [step]);

  const go = (n: number) => { setShowError(null); setStep(Math.max(0, Math.min(STEP_COUNT - 1, n))); };
  const next = () => {
    const err = stepError(step, s);
    if (err) { setShowError(err); document.getElementById('rw-name')?.focus(); return; }
    go(step + 1);
  };
  const back = () => go(step - 1);
  const cancel = () => onOpenChange(false);
  const close = (o: boolean) => { if (!o && !create.isPending) onOpenChange(false); };

  const saving = useRef(false);   // blocks a second save fired before the first one has even re-rendered (double Enter)
  const submit = () => {
    if (create.isPending || saving.current) return;
    const block = saveBlock(s, { debounced, fetching: lookup.isFetching });
    if (block) {
      if (block === MSG.nameRequired) { setShowError(block); setStep(STEP_NAME); } else toast.info(block);
      return;
    }
    saving.current = true;
    create.mutate(toPayload(s, match?.id ?? null), { onSettled: () => { saving.current = false; } });
  };

  const pastePhone = async () => {
    const text = await pasteText();
    if (text === null) { toast.error(MSG.clipboardDenied); return; }
    const pasted = phoneDigits(text);
    if (!pasted) { toast.info(MSG.clipboardEmpty); return; }
    set({ phone: pasted });
    document.getElementById('rw-phone')?.focus();
  };

  const chosen = splitProblems(s.problem);
  const last = step === STEP_REVIEW;

  // Enter = Next (same validation as the button), Enter on the last step = save; Ctrl+Enter still saves on the last step. Rules: lib/wizardKeys.ts
  const onKeyDownCapture = (e: React.KeyboardEvent) => {
    const a = wizardKeyAction(e.nativeEvent, targetInfo(e.target), last, true);
    if (a === 'none') return;
    e.preventDefault(); e.stopPropagation();
    if (a === 'next') next(); else if (a === 'save') submit();
  };

  const goClassic = onUseClassic && !create.isPending ? (
    <button type="button" onClick={() => { onOpenChange(false); onUseClassic(); }} className="text-xs font-semibold text-primary hover:underline">النموذج القديم</button>
  ) : undefined;

  return (
    <WizardShell
      open onOpenChange={close} title="استلام جهاز جديد" steps={STEP_NAMES} step={step} onNext={last ? submit : next} onBack={back} onCancel={cancel}
      nextLabel={last ? 'حفظ العملية' : 'التالي'} nextBusy={create.isPending} canGoBack={step > 0} headerExtra={goClassic} onKeyDownCapture={onKeyDownCapture}
    >
      <div ref={bodyRef} className="space-y-4">
        {step === STEP_PHONE && (
          <>
            <StepTitle title="رقم هاتف العميل" sub="اكتب الرقم أولاً: لو العميل مسجَّل يظهر اسمه تلقائياً" />
            <div className="flex gap-2">
              <Input id="rw-phone" aria-label="رقم الهاتف" dir="ltr" inputMode="tel" className={cn(bigField, 'text-right')} value={s.phone} onChange={(e) => set({ phone: e.target.value })} />
              <Button type="button" variant="outline" onClick={pastePhone} title="لصق الرقم المنسوخ" aria-label="لصق الرقم المنسوخ" className="h-12 shrink-0 gap-1.5">
                <ClipboardPaste className="size-4" aria-hidden />لصق
              </Button>
            </div>
            <LookupBar view={view} />
          </>
        )}

        {step === STEP_NAME && (
          <>
            <StepTitle title="اسم العميل" sub={locked ? MSG.registeredHint : 'اكتب اسم العميل'} />
            <div className="flex flex-col gap-1.5">
              <label htmlFor="rw-name" className="text-sm font-semibold">اسم العميل<span className="ms-1 text-danger">*</span></label>
              <Input id="rw-name" className={bigField} aria-invalid={!!showError} readOnly={locked} value={s.name}
                onChange={(e) => { set({ name: e.target.value, autoName: null }); setShowError(null); }} />
              {showError && <p role="alert" className="text-xs text-danger">{showError}</p>}
              {locked && (
                <button type="button" onClick={() => { setS(otherCustomer); setShowError(null); setStep(STEP_PHONE); }} className="self-start text-sm font-semibold text-primary hover:underline">عميل آخر؟</button>
              )}
            </div>
            {digits && <p className={hintCls}>الرقم: <span dir="ltr" className="inline-block">{digits}</span></p>}
          </>
        )}

        {step === STEP_MODEL && (
          <>
            <StepTitle title="موديل الجهاز" sub="اختياري، تقدر تتخطاه" />
            <Input id="rw-model" aria-label="موديل الجهاز" dir="ltr" className={cn(bigField, 'text-right')} placeholder="مثال: Samsung A12" value={s.model} onChange={(e) => set({ model: e.target.value })} />
          </>
        )}

        {step === STEP_PROBLEM && (
          <>
            <StepTitle title="العطل" sub="اختار من الجاهز أو اكتب بنفسك. اختياري، وممكن يتحدد بعد الفحص" />
            <Input id="rw-problem" aria-label="العطل" className={bigField} value={s.problem} onChange={(e) => set({ problem: e.target.value })} />
            <div aria-label="أعطال شائعة" className="flex flex-wrap gap-2">
              {COMMON_PROBLEMS.map((p) => {
                const on = chosen.includes(p);
                return (
                  <button key={p} type="button" aria-pressed={on} onClick={() => set({ problem: toggleProblem(s.problem, p) })}
                    className={cn('rounded-full border px-3 py-1.5 text-sm font-semibold transition-colors',
                      on ? 'border-primary bg-primary text-white' : 'border-border bg-card text-foreground hover:border-primary/60 hover:bg-primary-soft/50')}
                  >{p}</button>
                );
              })}
            </div>
          </>
        )}

        {step === STEP_DEPOSIT && (
          <>
            <StepTitle title="العربون" sub="اختياري: مبلغ استلمته من العميل الآن. لا يحدد سعر العملية" />
            <div className="flex gap-2">
              <MoneyInput id="rw-deposit" aria-label="مبلغ العربون (ج.م)" className={bigField} value={s.deposit} onChange={(v) => set({ deposit: v })} placeholder="0" />
              <Button type="button" variant="outline" className="h-12" onClick={() => { set({ deposit: null }); go(STEP_REVIEW); }}>تخطي</Button>
            </div>
            <p className={hintCls}>يتسجل كدفعة «عند الاستلام» على العملية، وتتحسب مع السعر لما تحدده.</p>
          </>
        )}

        {step === STEP_REVIEW && (
          <>
            <StepTitle title="مراجعة قبل الحفظ" sub="راجع البيانات ثم اضغط «حفظ العملية»" />
            <table className="w-full overflow-hidden rounded-xl border border-border bg-card text-sm" aria-label="ملخص الاستلام">
              <tbody>
                {reviewRows(s).map((r) => (
                  <tr key={r.label} className="border-b border-border last:border-0">
                    <td className="w-32 px-4 py-2.5 font-semibold text-muted">{r.label}</td>
                    <td className={cn('px-4 py-2.5 font-semibold', r.ltr && 'text-right')} dir={r.ltr ? 'ltr' : undefined}>{r.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {s.noteOpen ? (
              <div className="flex flex-col gap-1.5">
                <label htmlFor="rw-notes" className="text-sm font-semibold">ملاحظات</label>
                <Textarea id="rw-notes" rows={2} autoFocus value={s.notes} onChange={(e) => set({ notes: e.target.value })} />
              </div>
            ) : (
              <button type="button" onClick={() => set({ noteOpen: true })} className="text-sm font-semibold text-primary hover:underline">+ إضافة ملاحظة</button>
            )}
            {depositOf(s) !== null && <p className={hintCls}>العربون {formatEgp(depositOf(s) as number)} يتسجل دفعة، والعملية بدون سعر لحد ما تحدده.</p>}
          </>
        )}
      </div>
    </WizardShell>
  );
}

function StepTitle({ title, sub }: { title: string; sub: string }) {
  return <div><h2 className="text-lg font-bold">{title}</h2><p className="mt-0.5 text-sm text-muted">{sub}</p></div>;
}

function LookupBar({ view }: { view: ReturnType<typeof lookupView> }) {
  if (view.kind === 'none') return null;
  const base = 'rounded-lg px-3.5 py-2.5 text-sm';
  if (view.kind === 'registered') return <p role="status" className={cn(base, 'bg-success-soft font-bold text-success')}>✔ عميل مسجَّل: {view.name}</p>;
  if (view.kind === 'searching') return <p role="status" className={cn(base, 'bg-background text-muted')}>{MSG.searching}</p>;
  if (view.kind === 'error') return <p role="status" className={cn(base, 'bg-warning-soft text-warning')}>{MSG.searchFailed}</p>;
  return <p role="status" className={cn(base, 'bg-info-soft text-info')}>{MSG.notRegistered}</p>;
}
