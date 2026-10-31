import { useQuery } from '@tanstack/react-query';
import { Trash2, Zap } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { customersApi } from '@/api/customers';
import { Kbd } from '@/components/Kbd';
import { MoneyInput } from '@/components/MoneyInput';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { saveIntent } from '@/lib/hotkeys';
import { itemLabel } from '@/lib/itemName';
import { formatEgp } from '@/lib/money';
import { useIsManager } from '@/modules/auth/role';
import { useDebounced } from '../hooks/useDebounced';
import { useCreateQuick } from '../hooks/useRepairs';
import {
  clearPart, emptyQuick, MIN_PHONE_DIGITS, phoneDigits, pickPart, quickTotals, setQuantity, toQuickPayload, validateQuick, type QuickFormState,
} from '../lib/quickForm';
import { PartPicker } from './PartPicker';

/**
 * «طياري»: a customer who does not leave the device (or buys a part) and walks out. Everything optional except the price;
 * the job is recorded AND delivered in one step. Ctrl+Enter saves, Ctrl+Shift+Enter saves and opens an empty one for the next customer.
 */
export function QuickRepairDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const isManager = useIsManager();
  const [f, setF] = useState<QuickFormState>(emptyQuick);
  const [showErrors, setShowErrors] = useState(false);
  /** the name in the box was filled by the phone lookup (so it may be taken back when the phone changes) */
  const [autoName, setAutoName] = useState<string | null>(null);
  /** bumped after each save so the part search is rebuilt and takes the focus again */
  const [round, setRound] = useState(0);
  const closeAfter = useRef(true);

  const reset = () => { setF(emptyQuick()); setAutoName(null); setShowErrors(false); setRound((r) => r + 1); };
  const create = useCreateQuick((d) => {
    toast.success(`تم تسجيل طياري ${d.repair.deviceCode} · ${formatEgp(d.repair.total)}`);
    reset();
    if (closeAfter.current) onOpenChange(false);
  });
  // a dialog closed without saving leaves nothing behind for the next customer
  useEffect(() => { if (!open) reset(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [open]);

  const digits = phoneDigits(f.customerPhone);
  const debouncedDigits = useDebounced(digits, 250);
  const lookup = useQuery({
    queryKey: ['customers', 'phone-lookup', debouncedDigits],
    queryFn: () => customersApi.list({ q: debouncedDigits, pageSize: 10 }),
    enabled: open && debouncedDigits.length >= 8,
  });
  // only a customer whose WHOLE number equals the typed one counts (a partial number must never link anybody)
  const match = digits.length >= 8 && digits === debouncedDigits
    ? lookup.data?.rows.find((c) => phoneDigits(c.phone ?? '') === digits) ?? null
    : null;
  useEffect(() => {
    if (match) {
      if (f.customerName !== match.name) { setAutoName(match.name); setF((p) => ({ ...p, customerName: match.name })); }
    } else if (autoName !== null) {
      setF((p) => (p.customerName === autoName ? { ...p, customerName: '' } : p));
      setAutoName(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [match?.id]);

  const t = quickTotals(f);
  const errors = validateQuick(f);
  const shown = (k: string): string | undefined => (showErrors ? errors[k] : undefined);
  const owing = t.remaining > 0;
  const set = (patch: Partial<QuickFormState>) => setF((p) => ({ ...p, ...patch }));

  const submit = (mode: 'close' | 'new') => {
    if (create.isPending) return;
    setShowErrors(true);
    const first = Object.values(errors)[0];
    if (first) { toast.error(first); return; }
    if (digits.length >= 8 && (digits !== debouncedDigits || lookup.isFetching)) { toast.info('لحظة، جارٍ البحث عن رقم الهاتف…'); return; }
    closeAfter.current = mode === 'close';
    create.mutate(toQuickPayload(f, match?.id ?? null));
  };

  return (
    <DialogShell
      open={open} onOpenChange={onOpenChange} size="lg"
      title={<span className="flex items-center gap-2"><Zap size={20} className="text-warning" aria-hidden="true" />طياري</span>}
      description="شغل سريع على الماشي: بيتسجل ويتسلّم فوراً. كله اختياري ما عدا السعر"
      footer={<>
        <Button onClick={() => submit('close')} disabled={create.isPending}>{create.isPending ? 'جارٍ الحفظ…' : 'حفظ'}<Kbd>Ctrl+Enter</Kbd></Button>
        <Button variant="soft" onClick={() => submit('new')} disabled={create.isPending} title="حفظ وفتح نافذة جديدة فاضية للعميل اللي بعده">حفظ وجديد<Kbd>Ctrl+Shift+Enter</Kbd></Button>
        <Button variant="outline" onClick={() => onOpenChange(false)}>إلغاء<Kbd>Esc</Kbd></Button>
      </>}
    >
      <form
        className="space-y-5" noValidate
        onSubmit={(e) => { e.preventDefault(); submit('close'); }}
        onKeyDownCapture={(e) => { const intent = saveIntent(e.nativeEvent); if (intent) { e.preventDefault(); e.stopPropagation(); submit(intent); } }}
      >
        <section aria-label="القطعة" className="space-y-2">
          {f.part ? (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-primary/40 bg-primary-soft/50 px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-bold">{itemLabel(f.part.name, f.part.brand)}</div>
                <div className={shown('quantity') ? 'text-xs text-danger' : 'text-xs text-muted'}>
                  {shown('quantity') ?? `المتاح ${f.part.quantity} · سعر القطعة ${formatEgp(f.part.sellPrice)}${isManager ? ` · تكلفتها ${formatEgp(f.part.purchasePrice)}` : ''}`}
                </div>
              </div>
              <label className="flex items-center gap-2 text-xs font-semibold text-muted">الكمية
                <Input type="number" min={1} max={f.part.quantity} aria-label="الكمية" className="h-9 w-20 text-center" value={f.quantity}
                  onChange={(e) => setF((p) => setQuantity(p, Math.floor(Number(e.target.value)) || 0))} />
              </label>
              <button type="button" aria-label="شيل القطعة" title="شيل القطعة (شغل يد بس)" onClick={() => setF((p) => clearPart(p))} className="rounded-md p-1.5 text-muted hover:bg-danger-soft hover:text-danger"><Trash2 size={16} /></button>
            </div>
          ) : (
            <>
              <PartPicker key={round} autoFocus onPick={(item) => setF((p) => pickPart(p, item))} placeholder="القطعة (اختياري): ابحث بالموديل أو النوع… مثال: a14 شاشة" />
              <p className="text-xs text-muted">من غير قطعة = شغل يد بس. القطعة اللي نفدت من المخزون مش بتتختار.</p>
            </>
          )}
        </section>

        <section className="grid gap-4 sm:grid-cols-2" aria-label="الجهاز والشغل">
          <Field label="اسم الجهاز (اختياري)" htmlFor="qk-model" hint={f.part ? 'اتكتب من اسم القطعة، تقدر تعدّله' : 'مثال: SAM A14'}>
            <Input id="qk-model" value={f.deviceModel} onChange={(e) => set({ deviceModel: e.target.value, modelEdited: e.target.value.trim() !== '' })} />
          </Field>
          <Field label="وصف الشغل (اختياري)" htmlFor="qk-work" hint="مثال: تغيير سوكت، تركيب جراب">
            <Input id="qk-work" value={f.work} onChange={(e) => set({ work: e.target.value })} />
          </Field>
        </section>

        <section className="grid gap-4 sm:grid-cols-2" aria-label="العميل">
          <Field label="رقم التليفون" htmlFor="qk-phone" required={owing} error={shown('customerPhone')}
            hint={owing ? 'مطلوب لأن عليه متبقي' : 'اختياري لو هيدفع كامل. لو مسجَّل يظهر اسمه لوحده'}>
            <Input id="qk-phone" dir="ltr" inputMode="tel" className="text-right" aria-invalid={!!shown('customerPhone')} value={f.customerPhone} onChange={(e) => set({ customerPhone: e.target.value })} />
            {match && <p role="status" className="text-xs font-semibold text-success">✓ عميل مسجَّل سابقاً — هيتربط بيه</p>}
          </Field>
          <Field label="اسم العميل" htmlFor="qk-name" required={owing} error={shown('customerName')} hint={owing ? 'مطلوب لأن عليه متبقي' : 'لو فاضي يتسجل «عميل طياري»'}>
            <Input id="qk-name" aria-invalid={!!shown('customerName')} readOnly={!!match} value={f.customerName} onChange={(e) => set({ customerName: e.target.value })} />
          </Field>
        </section>

        <section className="space-y-3 rounded-xl border border-border bg-background/60 p-4" aria-label="الحساب">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="السعر" htmlFor="qk-price" required error={shown('price')}>
              <MoneyInput id="qk-price" value={f.price} onChange={(v) => set({ price: v, priceEdited: v !== null })} aria-label="السعر" />
            </Field>
            <Field label="الخصم" htmlFor="qk-discount" error={shown('discount')}>
              <MoneyInput id="qk-discount" value={f.discount} onChange={(v) => set({ discount: v })} aria-label="الخصم" />
            </Field>
            <Field label="المدفوع الآن" htmlFor="qk-paid" error={shown('paidNow')} hint={f.paidEdited ? undefined : 'بيتحسب كامل لحد ما تغيّره'}>
              <MoneyInput id="qk-paid" value={f.paidEdited ? f.paidNow : t.total} onChange={(v) => set({ paidNow: v, paidEdited: true })} aria-label="المدفوع الآن" />
            </Field>
          </div>

          <div className={`flex items-center justify-between rounded-lg px-3 py-2 ${owing ? 'bg-warning-soft text-warning' : 'bg-success-soft text-success'}`} role="status">
            <span className="text-sm font-bold">{owing ? 'المتبقي على العميل (آجل)' : 'مدفوع بالكامل'}</span>
            <span className="flex items-center gap-3">
              {f.paidEdited && <button type="button" onClick={() => set({ paidEdited: false, paidNow: null })} className="text-xs font-semibold underline">دفع كامل</button>}
              <span className="text-lg font-extrabold">{formatEgp(t.remaining)}</span>
            </span>
          </div>

          <div className="space-y-1 text-xs">
            {t.autoDiscount > 0 && <p className="text-muted">السعر أقل من سعر القطعة ({formatEgp(t.partsPrice)}): الفرق {formatEgp(t.autoDiscount)} بيتسجل خصم.</p>}
            {f.part && t.labor > 0 && <p className="text-muted">الزيادة عن سعر القطعة ({formatEgp(t.labor)}) بتتسجل أجرة يد.</p>}
            {isManager && f.price !== null && (
              <p className={t.profit < 0 ? 'font-bold text-danger' : 'font-semibold text-success'}>
                {t.profit < 0 ? `⚠ السعر أقل من التكلفة — خسارة ${formatEgp(-t.profit)}` : `الربح: ${formatEgp(t.profit)}`}
                {owing && t.profit >= 0 && <span className="font-normal text-muted"> (بيدخل الأرباح فعلياً كل ما تحصّل)</span>}
              </p>
            )}
            {owing && <p className="text-muted">المتبقي بيظهر في «متبقي عند العملاء» وفي تنبيه العملاء اللي عليهم مبالغ، وتحصّله من تفاصيل العملية (الرقم {MIN_PHONE_DIGITS} أرقام على الأقل).</p>}
          </div>
        </section>
      </form>
    </DialogShell>
  );
}
