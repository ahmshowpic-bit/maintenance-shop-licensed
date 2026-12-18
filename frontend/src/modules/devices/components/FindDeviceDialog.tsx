import type { RepairDetails } from '@shared/types/repairs';
import { Hash, Zap } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { repairsApi } from '@/api/repairs';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { formatDateTime } from '@/lib/dates';
import { warrantyLabel, warrantyState } from '../lib/warranty';
import { parseDeviceNumber } from '@/lib/deviceCode';
import { formatEgp } from '@/lib/money';
import { useRepairActions } from '../hooks/useRepairs';
import { userErrorText } from '@/lib/userError';

/**
 * F6: type the number written on the sticker («25» = DV-0025), press Enter, and the device is there, from any page.
 * A device that is «جاهز» can be handed over right here (with the balance collected, or left owing); one that is still
 * under repair or already delivered shows its state and opens in the full details. Nothing here changes how a repair
 * is priced or recorded: it only uses the same requests as the details dialog (payment → status).
 */
export function FindDeviceDialog({ open, onOpenChange, onOpenDetails }: {
  open: boolean; onOpenChange: (o: boolean) => void; onOpenDetails: (repairId: number) => void;
}) {
  const [text, setText] = useState('');
  const [found, setFound] = useState<RepairDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const seq = useRef(0);
  const parsed = parseDeviceNumber(text);

  const focusInput = () => { inputRef.current?.focus(); inputRef.current?.select(); };

  // every time the dialog opens: empty field, nothing shown, cursor in the field (Radix would focus the close button)
  useEffect(() => {
    if (!open) return;
    seq.current++;
    setText(''); setFound(null); setError(null); setBusy(false);
    const t = setTimeout(focusInput, 60);
    return () => clearTimeout(t);
  }, [open]);

  const lookup = async () => {
    if (!parsed) {
      setFound(null);
      setError(text.trim() ? 'اكتب رقم الجهاز بالأرقام فقط، مثلاً 25' : 'اكتب رقم الجهاز المكتوب على الجهاز');
      return;
    }
    const mine = ++seq.current;
    setBusy(true); setError(null);
    try {
      const d = await repairsApi.byCode(parsed.code);
      if (mine === seq.current) setFound(d);
    } catch (e) {
      if (mine === seq.current) { setFound(null); setError(userErrorText(e, 'حدث خطأ غير متوقع')); }
    } finally {
      if (mine === seq.current) { setBusy(false); focusInput(); }
    }
  };

  return (
    <DialogShell
      open={open} onOpenChange={onOpenChange} size="md" title="فتح جهاز برقمه"
      description="اكتب الرقم المكتوب على الجهاز واضغط Enter"
    >
      <div className="space-y-4">
        <form className="flex items-start gap-2" onSubmit={(e) => { e.preventDefault(); void lookup(); }}>
          <div className="flex-1 space-y-1">
            <Input
              ref={inputRef} aria-label="رقم الجهاز" inputMode="numeric" autoComplete="off" dir="ltr" placeholder="رقم الجهاز"
              className="h-12 text-center text-2xl font-extrabold tracking-wider" value={text}
              onChange={(e) => { setText(e.target.value); setError(null); }} aria-invalid={error ? true : undefined}
            />
            <p className="h-4 text-center text-xs text-muted" dir="ltr">{parsed ? parsed.code : ''}</p>
          </div>
          <Button type="submit" className="h-12" disabled={busy}><Hash size={18} />{busy ? 'جارٍ البحث…' : 'فتح'}</Button>
        </form>

        {error && <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm font-semibold text-danger">{error}</p>}

        {found && (
          <FoundCard
            key={found.repair.id} details={found} onChange={setFound}
            onDone={() => { setText(''); focusInput(); }} onOpenDetails={() => onOpenDetails(found.repair.id)}
          />
        )}
      </div>
    </DialogShell>
  );
}

function FoundCard({ details, onChange, onDone, onOpenDetails }: {
  details: RepairDetails; onChange: (d: RepairDetails) => void; onDone: () => void; onOpenDetails: () => void;
}) {
  const { repair, customer } = details;
  const { addPayment, changeStatus } = useRepairActions(repair.id);
  const [busy, setBusy] = useState(false);
  const owes = repair.remaining > 0;
  const device = [repair.deviceType, repair.deviceModel].filter(Boolean).join(' · ');

  /**
   * collect = take the whole balance first. Two existing requests in order (payment → status): if the second one fails the
   * payment stays saved, and the card is refreshed with whatever did get saved so nothing on screen is stale.
   */
  const handOver = async (collect: boolean) => {
    setBusy(true);
    let latest = details;
    try {
      if (collect && owes) latest = (await addPayment.mutateAsync({ amount: repair.remaining, note: 'تحصيل عند التسليم' })).data;
      if (repair.status !== 'delivered') latest = (await changeStatus.mutateAsync({ status: 'delivered' })).data;
      toast.success(repair.status === 'delivered' ? `تم تحصيل ${formatEgp(repair.remaining)} من ${repair.deviceCode}` : `تم تسليم ${repair.deviceCode}`);
      onDone();
    } catch { /* the server's message was already shown by the mutation cache */ }
    finally { if (latest !== details) onChange(latest); setBusy(false); }
  };

  const money = (label: string, value: number, tone?: string) => (
    <div className="rounded-lg bg-card px-3 py-2 text-center">
      <div className="text-xs text-muted">{label}</div>
      <div className={cn('text-base font-extrabold', tone)} dir="ltr">{formatEgp(value)}</div>
    </div>
  );

  return (
    <section aria-label="الجهاز" className="space-y-3 rounded-xl border border-border bg-background p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-xl font-extrabold" dir="ltr">{repair.deviceCode}</span>
          {repair.isQuick && <span className="inline-flex items-center gap-1 rounded-full bg-warning-soft px-2 py-0.5 text-xs font-bold text-warning"><Zap size={12} />طياري</span>}
        </div>
        <StatusBadge status={repair.status} failed={repair.isFailed} />
      </div>

      <dl className="space-y-1 text-sm">
        <div className="flex gap-2"><dt className="w-16 shrink-0 text-muted">العميل</dt><dd className="font-semibold">{customer?.name ?? '—'}{customer?.phone && <span className="ms-2 text-muted" dir="ltr">{customer.phone}</span>}</dd></div>
        <div className="flex gap-2"><dt className="w-16 shrink-0 text-muted">الجهاز</dt><dd className="font-semibold">{device || '—'}</dd></div>
        <div className="flex gap-2"><dt className="w-16 shrink-0 text-muted">العطل</dt><dd className="font-semibold">{repair.problem || '—'}</dd></div>
        <div className="flex gap-2"><dt className="w-16 shrink-0 text-muted">الاستلام</dt><dd className="font-semibold">{formatDateTime(repair.receivedAt)}</dd></div>
        {repair.deliveredAt && <div className="flex gap-2"><dt className="w-16 shrink-0 text-muted">التسليم</dt><dd className="font-semibold">{formatDateTime(repair.deliveredAt)}</dd></div>}
        {repair.warrantyDays > 0 && (() => { const s = warrantyState(repair); return <div className="flex gap-2"><dt className="w-16 shrink-0 text-muted">الضمان</dt><dd className="font-semibold">{s.kind === 'active' ? `ساري · باقي ${s.daysLeft} يوم` : s.kind === 'expired' ? 'انتهى الضمان' : `${warrantyLabel(repair.warrantyDays)} (من التسليم)`}</dd></div>; })()}
      </dl>

      <div className="grid grid-cols-3 gap-2">
        {money('الإجمالي', repair.total)}
        {money('المدفوع', repair.paidTotal)}
        {money('المتبقي', repair.remaining, owes ? 'text-danger' : 'text-success')}
      </div>

      {repair.status === 'in_repair' && (
        <p className="text-sm text-muted">الجهاز ما يزال قيد الصيانة. سجّل القطع والأجرة من التفاصيل ليصبح جاهزًا للتسليم.</p>
      )}

      <div className="flex flex-wrap gap-2">
        {repair.status === 'ready' && (owes ? (
          <>
            <Button variant="success" disabled={busy} onClick={() => void handOver(true)}>{busy ? 'جارٍ الحفظ…' : `تحصيل ${formatEgp(repair.remaining)} وتسليم`}</Button>
            <Button variant="outline" disabled={busy} onClick={() => void handOver(false)}>تسليم والمتبقي آجل</Button>
          </>
        ) : (
          <Button variant="success" disabled={busy} onClick={() => void handOver(false)}>{busy ? 'جارٍ الحفظ…' : 'تسليم الجهاز'}</Button>
        ))}
        {repair.status === 'delivered' && owes && (
          <Button variant="success" disabled={busy} onClick={() => void handOver(true)}>{busy ? 'جارٍ الحفظ…' : `تحصيل المتبقي ${formatEgp(repair.remaining)}`}</Button>
        )}
        <Button variant="outline" disabled={busy} onClick={onOpenDetails}>فتح التفاصيل</Button>
      </div>
    </section>
  );
}
