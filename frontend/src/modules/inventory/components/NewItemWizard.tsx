import { ITEM_CONDITION_LABEL, ITEM_ORIGIN_LABEL, type ItemCondition, type ItemOrigin } from '@shared/types/enums';
import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { inventoryApi } from '@/api/inventory';
import { MoneyInput } from '@/components/MoneyInput';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/input';
import { WizardShell } from '@/components/ui/wizard';
import { cn } from '@/lib/cn';
import { targetInfo, wizardKeyAction } from '@/lib/wizardKeys';
import { formatEgp } from '@/lib/money';
import { useDebounced } from '@/modules/devices/hooks/useDebounced';
import { useBrands, useCategories, useInventoryWrite, useModelSuggestions } from '../hooks/useInventory';
import { findDuplicates, priceWithMargin, sameNameOtherBrands, SCREEN_TYPES, suggestName, toCreatePayload, emptyItemForm, type ItemFormState } from '../lib/itemForm';
import { blockedNote, IS_CATEGORY, IS_EXTRA, IS_NAME, IS_PRICES, IS_REVIEW, ITEM_STEP_COUNT, ITEM_STEP_NAMES, itemReviewRows, profitView, withPendingModel } from '../lib/itemWizard';
import { addModel } from '../lib/itemForm';
import { BrandSelect } from './BrandSelect';
import { ChoiceChips, SuggestionChips } from './ChoiceChips';

const hintCls = 'text-xs text-muted';
const bigField = 'h-12 text-base';
/** Enter walks the fields of a step in this order, then moves to the next step (Android: "Enter moves to the next field then step"). */
const FIELD_ORDER: Record<number, string[]> = { [IS_NAME]: ['iw-brand-custom', 'iw-name'], [IS_PRICES]: ['iw-cost', 'iw-sell', 'iw-open'] };   // step 4 (all optional): Enter = Next from anywhere

/** «صنف جديد» step by step (same 5 steps and rules as the Android app). The classic one-page form stays available through «النموذج القديم». */
export function NewItemWizard({ open, onOpenChange, onUseClassic }: { open: boolean; onOpenChange: (o: boolean) => void; onUseClassic?: () => void }) {
  return open ? <Inner key="item-wizard" onOpenChange={onOpenChange} onUseClassic={onUseClassic} /> : null;
}

function Inner({ onOpenChange, onUseClassic }: { onOpenChange: (o: boolean) => void; onUseClassic: (() => void) | undefined }) {
  const cats = useCategories();
  const brands = useBrands();
  const [step, setStep] = useState(IS_CATEGORY);
  const [f, setF] = useState<ItemFormState>(() => emptyItemForm(null));
  const [modelText, setModelText] = useState('');
  const bodyRef = useRef<HTMLDivElement>(null);
  const set = <K extends keyof ItemFormState>(k: K, v: ItemFormState[K]) => setF((p) => ({ ...p, [k]: v }));

  const categories = cats.data ?? [];
  const category = categories.find((c) => c.id === f.categoryId);
  const isScreen = category?.isScreen ?? false;
  const last = step === IS_REVIEW;

  const modelQ = useDebounced(modelText, 200);
  const modelSug = useModelSuggestions(modelQ);
  const nameSuggestion = suggestName(category?.name, f);
  const nameQ = useDebounced(f.name.trim(), 300);
  const similar = useQuery({
    queryKey: ['inventory', 'similar', nameQ, f.categoryId], enabled: nameQ.length >= 2 && f.categoryId !== null,
    queryFn: () => inventoryApi.searchItems({ q: nameQ, ...(f.categoryId !== null ? { categoryId: f.categoryId } : {}), limit: 30 }),
  });
  const duplicates = findDuplicates(similar.data ?? [], f);
  const otherBrands = f.brand.trim() ? [] : sameNameOtherBrands(similar.data ?? [], f);

  const save = useInventoryWrite(
    (v: { form: ItemFormState }) => inventoryApi.create(toCreatePayload(v.form, isScreen)),
    (r) => { toast.success(`تمت إضافة «${r.name}»`); onOpenChange(false); },
  );

  // focus the first field of the step we are on
  useEffect(() => {
    const id = { [IS_NAME]: 'iw-name', [IS_PRICES]: 'iw-cost', [IS_EXTRA]: 'iw-models' }[step];
    const t = setTimeout(() => {
      const el = id ? document.getElementById(id) : step === IS_REVIEW ? document.querySelector<HTMLElement>('[data-testid="wizard-next"]') : null;   // review: focus the save button so Ctrl+Enter works at once
      el?.focus();
    }, 40);
    return () => clearTimeout(t);
  }, [step]);

  const form = withPendingModel(f, modelText);
  const blocked = blockedNote(step, form);
  const go = (n: number) => setStep(Math.max(0, Math.min(ITEM_STEP_COUNT - 1, n)));
  const next = () => {
    if (blocked) return;
    if (step === IS_EXTRA && modelText.trim()) { set('models', addModel(f.models, modelText)); setModelText(''); }
    go(step + 1);
  };
  const saving = useRef(false);   // blocks a second save fired before the first one has even re-rendered (double Enter)
  const submit = () => {
    if (save.isPending || saving.current || blocked) return;
    saving.current = true;
    save.mutate({ form }, { onSettled: () => { saving.current = false; } });
  };
  const commitModel = (raw = modelText) => { if (raw.trim()) { set('models', addModel(f.models, raw)); setModelText(''); } };

  // Enter = next field of the step, then Next (same validation as the button); on the last step Enter = save; Ctrl+Enter still saves on the last step. Rules: lib/wizardKeys.ts
  const onKeyDownCapture = (e: React.KeyboardEvent) => {
    const a = wizardKeyAction(e.nativeEvent, targetInfo(e.target), last, true);
    if (a === 'none') return;
    e.preventDefault(); e.stopPropagation();
    if (a === 'save') { submit(); return; }
    if (a !== 'next') return;
    const id = (e.target as HTMLElement).id;
    const order = (FIELD_ORDER[step] ?? []).filter((x) => document.getElementById(x));
    const nextId = order[order.indexOf(id) + 1];
    if (order.includes(id) && nextId) document.getElementById(nextId)?.focus(); else next();
  };

  const profit = profitView(f);
  const modelChips = (modelSug.data ?? []).filter((m) => !f.models.some((x) => x.toLowerCase() === m.name.toLowerCase())).slice(0, 8);

  const info = (
    <>
      {step === IS_NAME && duplicates.length > 0 && (
        <p role="alert" className="rounded-lg bg-warning-soft px-3 py-2 text-xs text-warning">
          هذا الصنف موجود بالفعل بنفس الشركة والتصنيف: {duplicates.map((d) => `${d.name} (الكمية ${d.quantity})`).join(' ، ')} — لزيادة الكمية استخدم «شراء» بدل صنف جديد.
        </p>
      )}
      {step === IS_NAME && otherBrands.length > 0 && (
        <p className="rounded-lg bg-background px-3 py-2 text-xs text-muted">
          يوجد بنفس الاسم لشركات أخرى: {otherBrands.slice(0, 4).map((d) => `${d.brand ?? 'بدون شركة'}`).join(' ، ')}. اختر الشركة للتأكد من عدم التكرار.
        </p>
      )}
      {step === IS_PRICES && profit.kind !== 'none' && (
        <p data-testid="profit-bar" className={cn('rounded-lg px-3 py-2 text-sm font-bold', profit.kind === 'profit' ? 'bg-success-soft text-success' : profit.kind === 'loss' ? 'bg-danger-soft text-danger' : 'bg-background text-muted')}>
          {profit.kind === 'profit' ? 'ربح' : profit.kind === 'loss' ? 'خسارة' : 'بدون ربح'}{profit.kind !== 'zero' && ` ${formatEgp(profit.amount)} في القطعة${profit.percent !== null ? ` (${profit.percent}%)` : ''}`}
        </p>
      )}
      {blocked && <p role="status" data-testid="blocked-note" className="text-xs font-semibold text-warning">{blocked}</p>}
    </>
  );

  const goClassic = onUseClassic && !save.isPending ? (
    <button type="button" onClick={() => { onOpenChange(false); onUseClassic(); }} className="text-xs font-semibold text-primary hover:underline">النموذج القديم</button>
  ) : undefined;

  return (
    <WizardShell
      open onOpenChange={(o) => { if (!o && !save.isPending) onOpenChange(false); }} title="صنف جديد" steps={ITEM_STEP_NAMES} step={step}
      onNext={last ? submit : next} onBack={() => go(step - 1)} onCancel={() => onOpenChange(false)}
      nextLabel={last ? 'إضافة الصنف' : 'التالي'} nextBusy={save.isPending} nextDisabled={!!blocked} canGoBack={step > 0} headerExtra={goClassic} onKeyDownCapture={onKeyDownCapture}
      footerExtra={step === IS_EXTRA ? <Button variant="ghost" onClick={() => go(IS_REVIEW)} disabled={!!blocked} data-testid="wizard-skip">تخطي</Button> : undefined}
      infoBar={blocked || duplicates.length > 0 || otherBrands.length > 0 || (step === IS_PRICES && profit.kind !== 'none') ? info : undefined}
    >
      <div ref={bodyRef} className="space-y-4">
        {step === IS_CATEGORY && (
          <>
            <StepTitle title="التصنيف" sub="اختر نوع الصنف" />
            <ChoiceChips label="التصنيف" value={f.categoryId} options={categories.map((c) => ({ value: c.id, label: c.name }))} onChange={(v) => set('categoryId', v)} />
          </>
        )}

        {step === IS_NAME && (
          <>
            <StepTitle title="الشركة والاسم" sub="اختر الشركة ليتأكد البرنامج أنك لا تكرر صنفاً موجوداً" />
            <div className="flex flex-col gap-1.5">
              <label htmlFor="iw-brand" className="text-sm font-semibold">الشركة</label>
              <BrandSelect id="iw-brand" value={f.brand} onChange={(b) => set('brand', b)} stored={brands.data ?? []} />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="iw-name" className="text-sm font-semibold">اسم الصنف<span className="ms-1 text-danger">*</span></label>
              <Input id="iw-name" className={bigField} value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="مثال: شاشة Honor X6A" />
              {!f.name.trim() && nameSuggestion && (
                <SuggestionChips label="اقتراح الاسم" items={[{ key: 's', label: nameSuggestion, hint: 'استخدمه' }]} onPick={() => set('name', nameSuggestion)} />
              )}
            </div>
          </>
        )}

        {step === IS_PRICES && (
          <>
            <StepTitle title="الأسعار والكمية" sub="سعر الجملة وسعر البيع مطلوبان" />
            <div className="flex flex-col gap-1.5">
              <label htmlFor="iw-cost" className="text-sm font-semibold">سعر الجملة (ج.م)<span className="ms-1 text-danger">*</span></label>
              <MoneyInput id="iw-cost" className={bigField} value={f.purchasePrice} onChange={(v) => set('purchasePrice', v)} />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="iw-sell" className="text-sm font-semibold">سعر البيع (ج.م)<span className="ms-1 text-danger">*</span></label>
              <MoneyInput id="iw-sell" className={bigField} value={f.sellPrice} onChange={(v) => set('sellPrice', v)} />
              {f.purchasePrice !== null && f.purchasePrice > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted">جملة +
                  {[20, 30, 50].map((p) => (
                    <button key={p} type="button" onClick={() => set('sellPrice', priceWithMargin(f.purchasePrice as number, p))} className="rounded-full border border-border px-2 py-0.5 font-semibold hover:bg-primary-soft">{p}%</button>
                  ))}
                </div>
              )}
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="iw-open" className="text-sm font-semibold">الكمية الموجودة الآن</label>
              <Input id="iw-open" inputMode="numeric" dir="ltr" className={cn(bigField, 'text-right')} value={f.openingQuantity} onChange={(e) => set('openingQuantity', e.target.value)} placeholder="0" />
              <p className={hintCls}>رصيد افتتاحي، لا يُخصم من الدرج</p>
            </div>
          </>
        )}

        {step === IS_EXTRA && (
          <>
            <StepTitle title="تفاصيل إضافية" sub="كلها اختيارية، ويمكنك الضغط على «تخطي»" />
            <div className="flex flex-col gap-1.5">
              <label htmlFor="iw-models" className="text-sm font-semibold">الموديلات المتوافقة</label>
              {f.models.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {f.models.map((m) => (
                    <span key={m} className="inline-flex items-center gap-1 rounded-full bg-primary-soft px-2.5 py-1 text-xs font-semibold text-primary">
                      {m}<button type="button" aria-label={`إزالة ${m}`} onClick={() => set('models', f.models.filter((x) => x !== m))}><X size={12} /></button>
                    </span>
                  ))}
                </div>
              )}
              <Input id="iw-models" data-wizard-enter="own-if-text" value={modelText} onChange={(e) => setModelText(e.target.value)} onBlur={() => commitModel()}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',' || e.key === '،') { e.preventDefault(); commitModel(); } }} placeholder="A12 ، Note 8 …" />
              <p className={hintCls}>اكتب الموديل واضغط Enter أو فاصلة، أو اضغط أحد المقترحات</p>
              <SuggestionChips label="موديلات مقترحة" onPick={(k) => commitModel(String(k))} items={modelChips.map((m) => ({ key: m.name, label: m.name }))} />
            </div>
            {isScreen && (
              <>
                <div className="space-y-1.5"><div className="text-sm font-semibold">نوع الشاشة</div>
                  <ChoiceChips label="نوع الشاشة" clearable value={f.screenType || null} options={SCREEN_TYPES.map((t) => ({ value: t, label: t }))} onChange={(v) => set('screenType', v ?? '')} />
                </div>
                <div className="space-y-1.5"><div className="text-sm font-semibold">الإطار</div>
                  <ChoiceChips label="الإطار" clearable value={f.hasFrame || null} options={[{ value: 'yes', label: 'بإطار' }, { value: 'no', label: 'بدون إطار' }]} onChange={(v) => set('hasFrame', v ?? '')} />
                </div>
              </>
            )}
            <div className="space-y-1.5"><div className="text-sm font-semibold">الحالة</div>
              <ChoiceChips label="الحالة" value={f.condition} options={(Object.keys(ITEM_CONDITION_LABEL) as ItemCondition[]).map((c) => ({ value: c, label: ITEM_CONDITION_LABEL[c] }))} onChange={(v) => v && set('condition', v)} />
            </div>
            <div className="space-y-1.5"><div className="text-sm font-semibold">الأصل</div>
              <ChoiceChips label="الأصل" clearable value={f.origin || null} options={(Object.keys(ITEM_ORIGIN_LABEL) as ItemOrigin[]).map((o) => ({ value: o, label: ITEM_ORIGIN_LABEL[o] }))} onChange={(v) => set('origin', v ?? '')} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="iw-min" className="text-sm font-semibold">الحد الأدنى للتنبيه</label>
                <Input id="iw-min" inputMode="numeric" dir="ltr" className="text-right" value={f.minQuantity} onChange={(e) => set('minQuantity', e.target.value)} />
              </div>
              <div className="flex flex-col gap-1.5">
                <label htmlFor="iw-code" className="text-sm font-semibold">الكود الداخلي</label>
                <Input id="iw-code" dir="ltr" className="text-right" value={f.internalCode} onChange={(e) => set('internalCode', e.target.value)} />
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="iw-notes" className="text-sm font-semibold">ملاحظات</label>
              <Textarea id="iw-notes" rows={2} value={f.notes} onChange={(e) => set('notes', e.target.value)} />
            </div>
          </>
        )}

        {step === IS_REVIEW && (
          <>
            <StepTitle title="مراجعة قبل الحفظ" sub="راجع البيانات ثم اضغط «إضافة الصنف»" />
            <table className="w-full overflow-hidden rounded-xl border border-border bg-card text-sm" aria-label="ملخص الصنف">
              <tbody>
                {itemReviewRows(form, category?.name).map((r) => (
                  <tr key={r.label} className="border-b border-border last:border-0">
                    <td className="w-40 px-4 py-2 font-semibold text-muted">{r.label}</td>
                    <td className={cn('px-4 py-2 font-semibold', r.ltr && 'text-right')} dir={r.ltr ? 'ltr' : undefined}>{r.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>
    </WizardShell>
  );
}

function StepTitle({ title, sub }: { title: string; sub: string }) {
  return <div><h2 className="text-lg font-bold">{title}</h2><p className="mt-0.5 text-sm text-muted">{sub}</p></div>;
}
