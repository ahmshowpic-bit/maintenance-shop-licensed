import type { RepairStatus } from '@shared/types/enums';
import type { CustomerBrief, RepairDetails } from '@shared/types/repairs';
import { Pencil, Printer, ShieldCheck, Trash2, Truck, UserPlus, Wrench, Zap } from 'lucide-react';
import { useIsManager } from '@/modules/auth/role';
import { useEffect, useState } from 'react';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { Collapsible } from '@/components/ui/collapsible';
import { DialogShell } from '@/components/ui/dialog';
import { Field, Input, Textarea } from '@/components/ui/input';
import { formatDateTime } from '@/lib/dates';
import { REPAIR_STATUS_LABEL } from '@/lib/labels';
import { formatEgp } from '@/lib/money';
import { toast } from 'sonner';
import { useQuickActions } from '@/layouts/QuickActions';
import { useRepair, useRepairActions } from '../hooks/useRepairs';
import { canRepeatFor } from '../lib/sameCustomer';
import { ConvertQuickDialog } from './ConvertQuickDialog';
import { printStickerWithToast } from './LabelPrintControls';
import { DeleteRepairDialog } from './DeleteRepairDialog';
import { PartsPanel } from './PartsPanel';
import { WarrantyPicker } from './WarrantyPicker';
import { warrantyLabel, warrantyState } from '../lib/warranty';
import { PaymentForm, PaymentsList } from './PaymentsPanel';
import { PricingPanel } from './PricingPanel';
import { QuickCustomerPanel } from './QuickCustomerPanel';
import { ReadyDialog } from './ReadyDialog';
import { StatusControl } from './StatusControl';
import { userErrorText } from '@/lib/userError';

function warrantyText(r: { warrantyDays: number; deliveredAt: string | null }): string {
  const s = warrantyState(r);
  switch (s.kind) {
    case 'none': return 'بدون ضمان';
    case 'pending': return `${warrantyLabel(s.days)} (تبدأ من التسليم)`;
    case 'active': return `${warrantyLabel(s.days)} · ساري حتى ${s.until} (باقي ${s.daysLeft} يوم)`;
    case 'expired': return `${warrantyLabel(s.days)} · انتهى في ${s.until}`;
  }
}

/** The warranty of the job, set right in the تجهيز flow: the same picker as the ready dialog, saved the moment it is chosen. */
function WarrantySection({ details }: { details: RepairDetails }) {
  const { repair } = details;
  const { updateInfo } = useRepairActions(repair.id);
  return (
    <div className="space-y-2">
      <WarrantyPicker value={repair.warrantyDays} onChange={(days) => updateInfo.mutate({ warrantyDays: days })} />
      <p className="text-xs text-muted">{updateInfo.isPending ? 'جارٍ الحفظ…' : 'الاختيار بيتحفظ فورًا، ويبدأ الضمان من يوم التسليم للعميل.'}</p>
    </div>
  );
}

function InfoPanel({ details }: { details: RepairDetails }) {
  const { repair } = details;
  const { updateInfo } = useRepairActions(repair.id);
  const [edit, setEdit] = useState(false);
  const [warrantyOpen, setWarrantyOpen] = useState(false);
  const [f, setF] = useState({ deviceType: repair.deviceType, deviceModel: repair.deviceModel ?? '', problem: repair.problem ?? '', notes: repair.notes ?? '', warrantyDays: repair.warrantyDays });
  const start = () => { setF({ deviceType: repair.deviceType, deviceModel: repair.deviceModel ?? '', problem: repair.problem ?? '', notes: repair.notes ?? '', warrantyDays: repair.warrantyDays }); setEdit(true); };

  if (edit) {
    return (
      <section aria-label="بيانات الجهاز" className="space-y-3">
        <h3 className="text-sm font-bold text-primary">بيانات الجهاز</h3>
        <div className="grid grid-cols-2 gap-3">
          <Field label="نوع الجهاز" htmlFor="ei-type"><Input id="ei-type" value={f.deviceType} onChange={(e) => setF({ ...f, deviceType: e.target.value })} /></Field>
          <Field label="موديل الجهاز" htmlFor="ei-model"><Input id="ei-model" value={f.deviceModel} onChange={(e) => setF({ ...f, deviceModel: e.target.value })} /></Field>
        </div>
        <Field label="العطل" htmlFor="ei-problem"><Input id="ei-problem" value={f.problem} onChange={(e) => setF({ ...f, problem: e.target.value })} /></Field>
        <Field label="ملاحظات" htmlFor="ei-notes"><Textarea id="ei-notes" rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        <Field label="الضمان (قطع + عمل يدوي)"><WarrantyPicker value={f.warrantyDays} onChange={(n) => setF({ ...f, warrantyDays: n })} /></Field>
        <div className="flex gap-2">
          <Button size="sm" disabled={!f.deviceType.trim() || updateInfo.isPending}
            onClick={() => updateInfo.mutate({ deviceType: f.deviceType.trim(), deviceModel: f.deviceModel.trim() || null, problem: f.problem.trim() || null, notes: f.notes.trim() || null, warrantyDays: f.warrantyDays }, { onSuccess: () => setEdit(false) })}>حفظ</Button>
          <Button size="sm" variant="outline" onClick={() => setEdit(false)}>إلغاء</Button>
        </div>
      </section>
    );
  }
  const row = (k: string, v: string | null) => (<div className="flex gap-2"><dt className="w-20 shrink-0 text-muted">{k}</dt><dd className="font-semibold">{v || '—'}</dd></div>);
  return (
    <section aria-label="بيانات الجهاز" className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-bold text-primary">بيانات الجهاز</h3>
        <div className="flex gap-1">
          <Button size="sm" variant="ghost" onClick={() => void printStickerWithToast(repair.deviceCode, repair.deviceModel, details.customer?.name)}><Printer size={14} />ملصق</Button>
          <Button size="sm" variant="ghost" onClick={start}><Pencil size={14} />تعديل</Button>
        </div>
      </div>
      <dl className="space-y-1.5 text-sm">
        {row('النوع', repair.deviceType)}{row('الموديل', repair.deviceModel)}{row('العطل', repair.problem)}{row('ملاحظات', repair.notes)}
        {row('الاستلام', formatDateTime(repair.receivedAt))}{repair.deliveredAt && row('التسليم', formatDateTime(repair.deliveredAt))}
        <div className="flex flex-wrap items-center gap-2">
          <dt className="w-20 shrink-0 text-muted">الضمان</dt>
          <dd className="min-w-0 flex-1 font-semibold">{warrantyText(repair)}</dd>
          <Button size="sm" variant="ghost" aria-expanded={warrantyOpen} onClick={() => setWarrantyOpen((v) => !v)}>
            <ShieldCheck size={14} />{warrantyOpen ? 'إغلاق' : 'تحديد الضمان'}
          </Button>
        </div>
      </dl>
      {warrantyOpen && (
        <div className="rounded-lg border border-border bg-background p-3">
          <WarrantyPicker value={repair.warrantyDays} onChange={(days) => updateInfo.mutate({ warrantyDays: days })} />
          <p className="mt-2 text-xs text-muted">{updateInfo.isPending ? 'جارٍ الحفظ…' : 'الاختيار بيتحفظ فورًا.'}</p>
        </div>
      )}
    </section>
  );
}

/** One line of the account table. */
function Line({ label, value, tone, strong }: { label: string; value: string; tone?: string; strong?: boolean }) {
  return (
    <div className="flex items-center justify-between px-3 py-2 text-sm">
      <span className={strong ? 'font-bold' : 'text-muted'}>{label}</span>
      <span className={`${strong ? 'font-extrabold' : 'font-semibold'} ${tone ?? ''}`}>{value}</span>
    </div>
  );
}

/** The whole bill on one card: parts + labor − discount = total, what was paid, what is left (the number the owner cares about at hand-over). */
function AccountCard({ details }: { details: RepairDetails }) {
  const { repair } = details;
  const owes = repair.remaining > 0;
  const free = repair.total === 0;   // nothing charged: not "settled", just no cost
  return (
    <section aria-label="الحساب" className="space-y-2">
      <h3 className="text-sm font-bold text-primary">الحساب</h3>
      <div className="divide-y divide-border overflow-hidden rounded-lg border border-border" aria-label="الملخص المالي">
        <Line label="القطع" value={formatEgp(repair.partsTotal)} />
        <Line label="أجرة اليد" value={formatEgp(repair.laborCost)} />
        {repair.discount > 0 && <Line label="الخصم" value={`- ${formatEgp(repair.discount)}`} tone="text-danger" />}
        <Line label="الإجمالي" value={formatEgp(repair.total)} strong />
        <Line label="المدفوع" value={formatEgp(repair.paidTotal)} tone="text-success" />
        <div className={`flex items-center justify-between px-3 py-2.5 ${owes ? 'bg-warning-soft text-warning' : free ? 'bg-background text-muted' : 'bg-success-soft text-success'}`}>
          <span className="text-sm font-bold">{repair.remaining < 0 ? 'مدفوع مقدّماً (قبل تحديد السعر)' : 'المتبقي'}</span>
          <span className="text-xl font-extrabold">{formatEgp(Math.abs(repair.remaining))}</span>
        </div>
      </div>
    </section>
  );
}

/**
 * Hand-over logic. "Deliver and collect" = pay the whole balance, then mark delivered (two requests, in that order, so a failure
 * never leaves a delivered device with a payment the owner did not see). "Deliver without collecting" with a balance asks first.
 */
function useDelivery(repairId: number, status: RepairStatus | undefined, remaining: number, deviceCode: string, onDelivered: () => void) {
  const { addPayment, changeStatus } = useRepairActions(repairId);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setConfirming(false); }, [repairId]);      // the dialog instance is reused: a question asked about one repair must not follow us to the next

  const deliver = async (collect: boolean) => {
    if (status !== 'ready') { toast.info('سجّل «الجهاز جاهز» أولًا قبل التسليم.'); return; }
    setBusy(true);
    try {
      if (collect && remaining > 0) await addPayment.mutateAsync({ amount: remaining, note: 'عند التسليم' });
      await changeStatus.mutateAsync({ status: 'delivered' });
      toast.success(`تم تسليم ${deviceCode}`);
      setConfirming(false);
      onDelivered();
    } catch { /* the server's message was already shown by the QueryClient; the screen shows what did get saved */ }
    finally { setBusy(false); }
  };
  /** "Deliver" with nothing collected: straight through if nothing is owed, otherwise ask. */
  const deliverUncollected = () => { if (remaining > 0) setConfirming(true); else void deliver(false); };
  return { confirming, setConfirming, busy, deliver, deliverUncollected };
}

function DeliveryFooter({ details, delivery, onClose, onDelete, onReady, onConvert }: { details: RepairDetails; delivery: ReturnType<typeof useDelivery>; onClose: () => void; onDelete: () => void; onReady: () => void; onConvert: () => void }) {
  const { repair } = details;
  const { openNewFor } = useQuickActions();
  const { changeStatus } = useRepairActions(repair.id);
  const { confirming, setConfirming, busy, deliver, deliverUncollected } = delivery;
  const delivered = repair.status === 'delivered';
  const owes = repair.remaining > 0;

  if (confirming && owes) {
    return (
      <div role="alertdialog" aria-label="تأكيد التسليم" className="flex w-full flex-wrap items-center gap-2 rounded-lg bg-warning-soft px-3 py-2">
        <span className="text-sm font-bold text-warning">سيبقى {formatEgp(repair.remaining)} دينًا على العميل. هل تريد التسليم دون تحصيل؟</span>
        <span className="ms-auto flex gap-2">
          <Button size="sm" disabled={busy} onClick={() => void deliver(false)}>{busy ? 'جارٍ التسليم…' : 'تأكيد التسليم كدين'}</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirming(false)}>تراجع</Button>
        </span>
      </div>
    );
  }
  return (
    <>
      {repair.status === 'in_repair' && <span className="text-sm text-muted">التسليم بعد تسجيل «الجهاز جاهز»</span>}
      {repair.status === 'ready' && (owes
        ? <>
            <Button variant="success" disabled={busy} onClick={() => void deliver(true)}><Truck size={16} />{busy ? 'جارٍ التسليم…' : `تسليم وتحصيل ${formatEgp(repair.remaining)}`}</Button>
            <Button variant="outline" disabled={busy} onClick={deliverUncollected}>تسليم بدون تحصيل</Button>
          </>
        : <Button variant="success" disabled={busy} onClick={() => void deliver(false)}><Truck size={16} />{busy ? 'جارٍ التسليم…' : 'تسليم الجهاز'}</Button>)}
      {repair.status === 'in_repair' && <Button variant="soft" disabled={changeStatus.isPending} onClick={onReady}>الجهاز جاهز؟</Button>}
      {delivered && <span className="text-sm font-semibold text-success">✓ تم التسليم{repair.deliveredAt ? ` · ${formatDateTime(repair.deliveredAt)}` : ''}</span>}
      {repair.isQuick && <Button variant="soft" title="عاد الجهاز أو يحتاج إلى عمل إضافي: يتحول إلى صيانة عادية بالرقم نفسه" onClick={onConvert}><Wrench size={15} />ترحيل لصيانة عادية</Button>}
      {canRepeatFor(details.customer) && <Button variant="outline" title="استلام جهاز آخر بنفس بيانات العميل" onClick={() => openNewFor(details.customer as CustomerBrief)}><UserPlus size={15} />جهاز جديد لنفس العميل</Button>}
      <Button variant="ghost" className="ms-auto text-danger" onClick={onDelete}><Trash2 size={15} />حذف العملية</Button>
      <Button variant="outline" onClick={onClose}>إغلاق</Button>
    </>
  );
}

/** Everything about one repair in one screen; every action updates the numbers on screen straight from the server's reply. */
export function RepairDetailsDialog({ repairId, onClose }: { repairId: number | null; onClose: () => void }) {
  const isManager = useIsManager();
  // after a successful delete this id must never be fetched again (a re-render can happen before the URL closes the dialog)
  const [goneId, setGoneId] = useState<number | null>(null);
  const q = useRepair(repairId === goneId ? null : repairId);
  const [deleting, setDeleting] = useState(false);
  const [readying, setReadying] = useState(false);
  const [converting, setConverting] = useState(false);
  const d = q.data;
  const actions = useRepairActions(repairId ?? 0);
  const delivery = useDelivery(repairId ?? 0, d?.repair.status, d?.repair.remaining ?? 0, d?.repair.deviceCode ?? '', onClose);

  return (
    <DialogShell
      open={repairId !== null} onOpenChange={(o) => !o && onClose()} size="xl"
      title={d ? <span className="flex items-center gap-3"><span className="ltr">{d.repair.deviceCode}</span><StatusBadge status={d.repair.status} failed={d.repair.isFailed} />{d.repair.isQuick && <span className="inline-flex items-center gap-1 rounded-full bg-warning-soft px-2.5 py-0.5 text-xs font-bold text-warning"><Zap size={12} aria-hidden="true" />طياري</span>}</span> : 'تفاصيل العملية'}
      description={d ? `${d.customer?.name ?? 'عميل غير معروف'}${d.customer?.phone ? ` · ${d.customer.phone}` : ''}` : undefined}
      footer={d && <DeliveryFooter details={d} delivery={delivery} onClose={onClose} onDelete={() => setDeleting(true)} onReady={() => setReadying(true)} onConvert={() => setConverting(true)} />}
    >
      {q.isPending && <p className="py-10 text-center text-muted">جارٍ التحميل…</p>}
      {q.isError && <p role="alert" className="py-10 text-center text-danger">{userErrorText(q.error, 'تعذّر تحميل العملية.')}</p>}
      {d && (
        <div className="space-y-4">
          <StatusControl value={d.repair.status} disabled={actions.changeStatus.isPending || delivery.busy}
            locked={d.repair.status === 'in_repair' ? { delivered: 'سجّل «جاهز» أولاً' } : undefined}
            onChange={(status) => {
              if (status === 'delivered') { if (d.repair.status === 'ready') delivery.deliverUncollected(); }
              else if (status === 'ready' && d.repair.status === 'in_repair') setReadying(true);   // first time «جاهز»: record parts / labor first
              else actions.changeStatus.mutate({ status });
            }} />
          <div className="grid items-start gap-6 lg:grid-cols-2">
            <div className="space-y-4">
              <AccountCard details={d} />
              {d.repair.isQuick && <QuickCustomerPanel details={d} />}
              <PaymentForm details={d} compact />
            </div>
            <div className="space-y-4">
              <InfoPanel details={d} />
              {/* The intake pictures stay on the phone (his decision: nothing paid, nothing uploaded). The record carries how
                  many there are, so this record does not look as if none were taken. No line when there are none. */}
              {d.repair.photoCount > 0 && (
                <p data-photos-on-phone className="rounded-lg border border-dashed border-border p-3 text-xs leading-6 text-muted">
                  {d.repair.photoCount === 1 ? 'توجد صورة واحدة' : d.repair.photoCount === 2 ? 'توجد صورتان' : `توجد ${d.repair.photoCount.toLocaleString('en-US')} صور`} لهذا الجهاز على الهاتف. تبقى الصور على الهاتف ولا تُرفع، وتُحذف بعد 30 يومًا من التسليم.
                </p>
              )}
              <div className="overflow-hidden rounded-lg border border-border">
                <Collapsible title="القطع المستخدمة" hint={d.items.length > 0 ? `${d.items.length} · ${formatEgp(d.repair.partsTotal)}` : 'لا يوجد'}><PartsPanel details={d} bare /></Collapsible>
                <Collapsible title="التسعير والخصم" hint={formatEgp(d.repair.total)}><PricingPanel details={d} bare /></Collapsible>
                {/* الضمان هنا، في نفس شاشة التجهيز اللي بيتسعّر فيها الجهاز ويطلع جاهز — مش مستخبي في «تعديل» */}
                <Collapsible title="الضمان" hint={warrantyText(d.repair)}><WarrantySection details={d} /></Collapsible>
                <Collapsible title="سجل الدفعات" hint={d.payments.length > 0 ? `${d.payments.length} دفعة` : 'لا يوجد'}><PaymentsList details={d} /></Collapsible>
                <Collapsible title="سجل الحالات وربح العملية">
                  <ol className="space-y-2 border-s-2 border-border ps-4 text-sm">
                    {[...d.statusHistory].reverse().map((h) => (
                      <li key={h.id}>
                        <span className="font-semibold">{REPAIR_STATUS_LABEL[h.toStatus]}</span>
                        <span className="text-xs text-muted"> · {formatDateTime(h.changedAt)}{h.note ? ` · ${h.note}` : ''}</span>
                      </li>
                    ))}
                  </ol>
                  {isManager && <p className="text-xs text-muted">ربح العملية: {formatEgp(d.repair.operationProfit)} · تكلفة القطع: {formatEgp(d.repair.partsCost)}</p>}
                </Collapsible>
              </div>
            </div>
          </div>
          {d.repair.isQuick && <ConvertQuickDialog key={`convert-${d.repair.id}-${converting}`} details={d} open={converting} onOpenChange={setConverting} onConverted={() => setConverting(false)} />}
          <ReadyDialog key={`ready-${d.repair.id}-${readying}`} details={d} open={readying} onOpenChange={setReadying} />
          <DeleteRepairDialog key={`${d.repair.id}-${d.items.length}-${d.ledger.capital}-${d.ledger.profit}`} details={d} open={deleting} onOpenChange={setDeleting} onDeleted={() => { setGoneId(d.repair.id); onClose(); }} />
        </div>
      )}
    </DialogShell>
  );
}
