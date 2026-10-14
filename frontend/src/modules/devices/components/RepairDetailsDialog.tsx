import type { RepairDetails } from '@shared/types/repairs';
import { Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { Field, Input, Textarea } from '@/components/ui/input';
import { formatDateTime } from '@/lib/dates';
import { REPAIR_STATUS_LABEL } from '@/lib/labels';
import { formatEgp } from '@/lib/money';
import { useRepair, useRepairActions } from '../hooks/useRepairs';
import { DeleteRepairDialog } from './DeleteRepairDialog';
import { PartsPanel } from './PartsPanel';
import { PaymentsPanel } from './PaymentsPanel';
import { PricingPanel } from './PricingPanel';
import { StatusControl } from './StatusControl';

function InfoPanel({ details }: { details: RepairDetails }) {
  const { repair } = details;
  const { updateInfo } = useRepairActions(repair.id);
  const [edit, setEdit] = useState(false);
  const [f, setF] = useState({ deviceType: repair.deviceType, deviceModel: repair.deviceModel ?? '', problem: repair.problem ?? '', notes: repair.notes ?? '' });
  const start = () => { setF({ deviceType: repair.deviceType, deviceModel: repair.deviceModel ?? '', problem: repair.problem ?? '', notes: repair.notes ?? '' }); setEdit(true); };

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
        <div className="flex gap-2">
          <Button size="sm" disabled={!f.deviceType.trim() || updateInfo.isPending}
            onClick={() => updateInfo.mutate({ deviceType: f.deviceType.trim(), deviceModel: f.deviceModel.trim() || null, problem: f.problem.trim() || null, notes: f.notes.trim() || null }, { onSuccess: () => setEdit(false) })}>حفظ</Button>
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
        <Button size="sm" variant="ghost" onClick={start}><Pencil size={14} />تعديل</Button>
      </div>
      <dl className="space-y-1.5 text-sm">
        {row('النوع', repair.deviceType)}{row('الموديل', repair.deviceModel)}{row('العطل', repair.problem)}{row('ملاحظات', repair.notes)}
        {row('الاستلام', formatDateTime(repair.receivedAt))}{repair.deliveredAt && row('التسليم', formatDateTime(repair.deliveredAt))}
      </dl>
    </section>
  );
}

function Money({ label, value, tone }: { label: string; value: number; tone?: string }) {
  return <div className="rounded-xl border border-border bg-card px-4 py-2.5"><div className="text-xs text-muted">{label}</div><div className={`text-lg font-extrabold ${tone ?? ''}`}>{formatEgp(value)}</div></div>;
}

/** Everything about one repair in one place; every action updates the numbers on screen straight from the server's reply. */
export function RepairDetailsDialog({ repairId, onClose }: { repairId: number | null; onClose: () => void }) {
  // after a successful delete this id must never be fetched again (a re-render can happen before the URL closes the dialog)
  const [goneId, setGoneId] = useState<number | null>(null);
  const q = useRepair(repairId === goneId ? null : repairId);
  const [deleting, setDeleting] = useState(false);
  const d = q.data;
  const actions = useRepairActions(repairId ?? 0);

  return (
    <DialogShell
      open={repairId !== null} onOpenChange={(o) => !o && onClose()} size="xl"
      title={d ? <span className="flex items-center gap-3"><span className="ltr">{d.repair.deviceCode}</span><StatusBadge status={d.repair.status} /></span> : 'تفاصيل العملية'}
      description={d ? `${d.customer?.name ?? 'عميل غير معروف'}${d.customer?.phone ? ` · ${d.customer.phone}` : ''}` : undefined}
      footer={d && <>
        <Button variant="outline" onClick={onClose}>إغلاق</Button>
        <Button variant="outline" className="ms-auto text-danger" onClick={() => setDeleting(true)}><Trash2 size={15} />حذف العملية</Button>
      </>}
    >
      {q.isPending && <p className="py-10 text-center text-muted">جارٍ التحميل…</p>}
      {q.isError && <p role="alert" className="py-10 text-center text-danger">تعذّر تحميل العملية: {q.error.message}</p>}
      {d && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <StatusControl value={d.repair.status} disabled={actions.changeStatus.isPending} onChange={(status) => actions.changeStatus.mutate({ status })} />
            <div className="grid grid-cols-3 gap-3" aria-label="الملخص المالي">
              <Money label="الإجمالي" value={d.repair.total} />
              <Money label="المدفوع" value={d.repair.paidTotal} tone="text-success" />
              <Money label="المتبقي" value={d.repair.remaining} tone={d.repair.remaining > 0 ? 'text-warning' : 'text-success'} />
            </div>
          </div>
          <div className="grid gap-8 lg:grid-cols-2">
            <div className="space-y-7"><InfoPanel details={d} /><PartsPanel details={d} /><PricingPanel details={d} /></div>
            <div className="space-y-7">
              <PaymentsPanel details={d} />
              <section aria-label="سجل الحالات" className="space-y-2">
                <h3 className="text-sm font-bold text-primary">سجل الحالات</h3>
                <ol className="space-y-2 border-s-2 border-border ps-4 text-sm">
                  {[...d.statusHistory].reverse().map((h) => (
                    <li key={h.id}>
                      <span className="font-semibold">{REPAIR_STATUS_LABEL[h.toStatus]}</span>
                      <span className="text-xs text-muted"> · {formatDateTime(h.changedAt)}{h.note ? ` · ${h.note}` : ''}</span>
                    </li>
                  ))}
                </ol>
              </section>
              <p className="text-xs text-muted">ربح العملية: {formatEgp(d.repair.operationProfit)} · تكلفة القطع: {formatEgp(d.repair.partsCost)}</p>
            </div>
          </div>
          <DeleteRepairDialog key={`${d.repair.id}-${d.items.length}-${d.ledger.capital}-${d.ledger.profit}`} details={d} open={deleting} onOpenChange={setDeleting} onDeleted={() => { setGoneId(d.repair.id); onClose(); }} />
        </div>
      )}
    </DialogShell>
  );
}
