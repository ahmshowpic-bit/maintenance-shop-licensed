import type { ReportSummary } from '@shared/types/reports';
import { formatEgp } from '@/lib/money';

/** Day-by-day: the pale bar is what was collected, the solid one the profit. Hover (or focus) a day for the figures. */
export function DailyChart({ daily }: { daily: ReportSummary['daily'] }) {
  const max = Math.max(1, ...daily.map((d) => Math.max(d.collected, d.profit)));
  const every = daily.length > 45 ? 7 : daily.length > 20 ? 2 : 1;
  return (
    <div>
      <div className="flex items-end gap-1 overflow-x-auto pb-1" style={{ height: 176 }} role="img" aria-label="التحصيل والربح يومياً">
        {daily.map((d) => (
          <div key={d.day} tabIndex={0} title={`${d.day} — محصَّل ${formatEgp(d.collected)} · ربح ${formatEgp(d.profit)} · ${d.received} عملية`}
            className="group flex h-full min-w-5 flex-1 items-end justify-center gap-0.5 rounded outline-none hover:bg-primary-soft/50 focus:bg-primary-soft/50">
            <div className="w-1/2 max-w-3 rounded-t bg-primary/30" style={{ height: `${(Math.max(d.collected, 0) / max) * 100}%` }} />
            <div className="w-1/2 max-w-3 rounded-t bg-success" style={{ height: `${(Math.max(d.profit, 0) / max) * 100}%` }} />
          </div>
        ))}
      </div>
      <div className="flex gap-1 text-[10px] text-muted">
        {daily.map((d, i) => <span key={d.day} className="min-w-5 flex-1 text-center">{i % every === 0 ? d.day.slice(8) : ''}</span>)}
      </div>
      <div className="mt-2 flex gap-4 text-xs text-muted">
        <span className="flex items-center gap-1.5"><i className="inline-block size-2.5 rounded-sm bg-primary/30" />المحصَّل</span>
        <span className="flex items-center gap-1.5"><i className="inline-block size-2.5 rounded-sm bg-success" />الربح</span>
      </div>
    </div>
  );
}
