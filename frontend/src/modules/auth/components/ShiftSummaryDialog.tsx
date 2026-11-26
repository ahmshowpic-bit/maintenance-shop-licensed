import type { DeviceJob, TeamRow } from '@shared/types/staff';
import { useQuery } from '@tanstack/react-query';
import { Fragment } from 'react';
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

/** One person's achievements as a sentence: «استلم 2 · أصلح 3 · سلّم 1». */
const doneText = (r: TeamRow): string => `استلم ${r.received} · أصلح ${r.ready} · سلّم ${r.delivered}`;

const ACTION_LABEL: Record<DeviceJob['action'], string> = { received: 'استلم', ready: 'أصلح', delivered: 'سلّم' };
const ACTION_CLS: Record<DeviceJob['action'], string> = { received: 'bg-info-soft text-info', ready: 'bg-success-soft text-success', delivered: 'bg-primary/10 text-primary' };

/** The devices one person touched today: device number + model + what they did (استلم / أصلح / سلّم). */
function JobsList({ jobs }: { jobs: DeviceJob[] }) {
  if (jobs.length === 0) return null;
  return (
    <ul className="space-y-1">
      {jobs.map((j, i) => (
        <li key={`${j.repairId}-${j.action}-${i}`} className="flex items-center gap-2 text-xs">
          <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold ${ACTION_CLS[j.action]}`}>{ACTION_LABEL[j.action]}</span>
          <span className="font-bold tabular-nums" dir="ltr">{j.deviceCode}</span>
          <span className="flex-1 truncate text-muted" dir="auto">{[j.deviceModel, j.customerName].filter(Boolean).join(' · ')}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Shown when someone locks the program: what today looked like, then the lock.
 * The manager sees the whole team (who received, repaired, delivered and collected); a technician sees the shop's device counts
 * and only his own achievements, never money and never his colleagues' numbers.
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
          <section aria-label="المحل اليوم">
            <h3 className="mb-1.5 text-sm font-bold">المحل اليوم</h3>
            <div className={`grid gap-3 ${d.collected !== null ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'}`}>
              <Stat label="استُلمت" value={d.devices.received} />
              <Stat label="أُصلحت (جاهزة)" value={d.devices.ready} />
              <Stat label="سُلّمت" value={d.devices.delivered} />
              {d.collected !== null && <Stat label="المحصّل" value={formatEgp(d.collected)} />}
            </div>
          </section>

          {d.team === null && (
            <section aria-label="إنجازك اليوم" className="rounded-xl border border-border bg-background px-4 py-3">
              <h3 className="mb-1 text-sm font-bold">إنجازك اليوم</h3>
              <p className="text-sm">{doneText(d.mine)}</p>
              {d.mine.jobs.length > 0 && <div className="mt-2 border-t border-border pt-2"><JobsList jobs={d.mine.jobs} /></div>}
            </section>
          )}

          {d.team !== null && d.team.length > 0 && (
            <section aria-label="إنجاز اليوم حسب الشخص">
              <h3 className="mb-1.5 text-sm font-bold">إنجاز اليوم حسب الشخص</h3>
              <div className="overflow-x-auto rounded-lg border border-border">
                <table className="w-full text-sm">
                  <thead className="bg-background text-xs text-muted">
                    <tr><th className="px-3 py-1.5 text-start font-semibold">الشخص</th><th className="px-2 py-1.5 font-semibold">استلم</th><th className="px-2 py-1.5 font-semibold">أصلح</th><th className="px-2 py-1.5 font-semibold">سلّم</th><th className="px-2 py-1.5 text-end font-semibold">حصّل</th></tr>
                  </thead>
                  <tbody className="divide-y divide-border tabular-nums">
                    {d.team.map((r) => (
                      <Fragment key={r.name}>
                        <tr className={r.unrecorded ? 'text-muted' : ''}>
                          <td className="px-3 py-1.5 font-bold" dir="auto">{r.name}</td>
                          <td className="px-2 py-1.5 text-center">{r.received}</td><td className="px-2 py-1.5 text-center">{r.ready}</td><td className="px-2 py-1.5 text-center">{r.delivered}</td>
                          <td className="px-2 py-1.5 text-end">{r.collected ? formatEgp(r.collected) : '—'}</td>
                        </tr>
                        {r.jobs.length > 0 && <tr><td colSpan={5} className="bg-background/60 px-3 py-2"><JobsList jobs={r.jobs} /></td></tr>}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
              {d.team.some((r) => r.unrecorded) && <p className="mt-1 text-[11px] text-muted">«غير مسجّل»: ما حدث قبل تفعيل نظام الفنيين أو بدون قفل، فلا يُعرف صاحبه.</p>}
            </section>
          )}

          {d.logins && d.logins.length > 0 && (
            <section aria-label="دخول اليوم">
              <h3 className="mb-1.5 text-sm font-bold">من فتح البرنامج اليوم</h3>
              <ul className="max-h-28 space-y-1 overflow-y-auto text-xs text-muted">
                {d.logins.map((l, i) => <li key={`${l.at}-${i}`} className="flex justify-between"><span dir="auto">{l.name}</span><span>{formatDateTime(l.at)}</span></li>)}
              </ul>
            </section>
          )}
        </div>
      )}
    </DialogShell>
  );
}
