import type { RepairListRow } from '@shared/types/repairs';
import { StatusBadge } from '@/components/StatusBadge';
import { formatDate } from '@/lib/dates';
import { formatEgp } from '@/lib/money';

const th = 'whitespace-nowrap px-3 py-2.5 text-start text-xs font-bold text-muted';
const td = 'px-3 py-3 align-middle';

export function RepairsTable({ rows, onOpen }: { rows: RepairListRow[]; onOpen: (id: number) => void }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[820px] text-sm">
        <thead className="border-b border-border bg-background/70">
          <tr>
            <th scope="col" className={th}>الكود</th><th scope="col" className={th}>العميل</th><th scope="col" className={th}>الجهاز</th>
            <th scope="col" className={th}>العطل</th><th scope="col" className={th}>الحالة</th>
            <th scope="col" className={th}>الإجمالي</th><th scope="col" className={th}>المدفوع</th><th scope="col" className={th}>المتبقي</th><th scope="col" className={th}>الاستلام</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((r) => (
            <tr key={r.id} onClick={() => onOpen(r.id)} className="cursor-pointer hover:bg-primary-soft/40">
              <td className={td}>
                <button type="button" onClick={(e) => { e.stopPropagation(); onOpen(r.id); }} className="ltr font-bold text-primary hover:underline" aria-label={`فتح العملية ${r.deviceCode}`}>{r.deviceCode}</button>
              </td>
              <td className={td}>
                <div className="font-semibold">{r.customer?.name ?? '—'}</div>
                {r.customer?.phone && <div className="ltr text-xs text-muted">{r.customer.phone}</div>}
              </td>
              <td className={td}><div>{r.deviceModel || '—'}</div><div className="text-xs text-muted">{r.deviceType}</div></td>
              <td className={`${td} max-w-44 truncate text-muted`} title={r.problem ?? undefined}>{r.problem || '—'}</td>
              <td className={td}><StatusBadge status={r.status} failed={r.isFailed} /></td>
              <td className={`${td} font-semibold`}>{formatEgp(r.total)}</td>
              <td className={`${td} text-success`}>{formatEgp(r.paidTotal)}</td>
              <td className={`${td} font-bold ${r.remaining > 0 ? 'text-warning' : 'text-muted'}`}>{r.remaining < 0 ? `مقدّم ${formatEgp(-r.remaining)}` : formatEgp(r.remaining)}</td>
              <td className={`${td} whitespace-nowrap text-xs text-muted`}>{formatDate(r.receivedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
