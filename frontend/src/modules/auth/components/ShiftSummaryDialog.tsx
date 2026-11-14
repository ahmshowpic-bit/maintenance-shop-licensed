import { useQuery } from '@tanstack/react-query';
import { Lock } from 'lucide-react';
import { settingsApi } from '@/api/settings';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { formatDateTime } from '@/lib/dates';
import { formatEgp } from '@/lib/money';

const Stat = ({ label, value }: { label: string; value: string | number }) => (
  <div className="rounded-xl border border-border bg-background px-3 py-2.5 text-center">
    <div className="text-xl font-extrabold tabular-nums">{value}</div>
    <div className="mt-0.5 text-xs text-muted">{label}</div>
  </div>
);

/**
 * Shown when someone locks the program: a quick look at today, then the lock. The manager also sees the money collected and who
 * worked (logins, number of changes per person); a technician sees only the device counts and his own changes, never money.
 */
export function ShiftSummaryDialog({ open, onLock, onCancel }: { open: boolean; onLock: () => void; onCancel: () => void }) {
  const q = useQuery({ queryKey: ['shift-summary'], queryFn: settingsApi.shiftSummary, enabled: open, staleTime: 0, gcTime: 0 });
  const d = q.data;
  return (
    <DialogShell
      open={open} onOpenChange={(o) => { if (!o) onCancel(); }} size="md" title="ملخص اليوم قبل القفل" {...(d ? { description: `${d.name} — ${d.date}` } : {})}
      footer={<><Button onClick={onLock}><Lock size={16} />قفل الآن</Button><Button variant="outline" onClick={onCancel}>رجوع للعمل</Button></>}
    >
      {q.isLoading && <p className="py-6 text-center text-sm text-muted">جارٍ تجهيز الملخص…</p>}
      {q.isError && <p role="alert" className="py-4 text-center text-sm text-danger">تعذّر تحميل الملخص، لكن يمكنك القفل الآن.</p>}
      {d && (
        <div className="space-y-4">
          <div className={`grid gap-3 ${d.collected !== null ? 'grid-cols-3' : 'grid-cols-2'}`}>
            <Stat label="أجهزة استُلمت اليوم" value={d.devices.received} />
            <Stat label="أجهزة سُلّمت اليوم" value={d.devices.delivered} />
            {d.collected !== null && <Stat label="المحصّل اليوم" value={formatEgp(d.collected)} />}
          </div>
          <p className="text-sm">عدد العمليات التي سجّلتها اليوم: <strong>{d.myOps}</strong></p>
          {d.byActor && d.byActor.length > 0 && (
            <section aria-label="نشاط اليوم حسب الشخص">
              <h3 className="mb-1.5 text-sm font-bold">نشاط اليوم</h3>
              <ul className="divide-y divide-border rounded-lg border border-border text-sm">
                {d.byActor.map((a) => <li key={a.name} className="flex justify-between px-3 py-1.5"><span dir="auto">{a.name}</span><strong className="tabular-nums">{a.ops} عملية</strong></li>)}
              </ul>
            </section>
          )}
          {d.logins && d.logins.length > 0 && (
            <section aria-label="دخول اليوم">
              <h3 className="mb-1.5 text-sm font-bold">من فتح البرنامج اليوم</h3>
              <ul className="max-h-32 space-y-1 overflow-y-auto text-xs text-muted">
                {d.logins.map((l, i) => <li key={`${l.at}-${i}`} className="flex justify-between"><span dir="auto">{l.name}</span><span>{formatDateTime(l.at)}</span></li>)}
              </ul>
            </section>
          )}
        </div>
      )}
    </DialogShell>
  );
}
