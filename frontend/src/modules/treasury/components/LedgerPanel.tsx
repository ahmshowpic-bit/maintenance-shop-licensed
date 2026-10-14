import { CAPITAL_KIND_LABEL, PROFIT_KIND_LABEL, type CapitalEntry, type ProfitEntry } from '@shared/types/treasury';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import type { LedgerSide } from '@/api/treasury';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input, Select } from '@/components/ui/input';
import { formatDateTime } from '@/lib/dates';
import { formatEgp } from '@/lib/money';
import { useLedger } from '../hooks/useTreasury';
import { dayStartIso, isDay, nextDayStartIso } from '../lib/range';

const PAGE_SIZE = 30;
const th = 'whitespace-nowrap px-3 py-2.5 text-start text-xs font-bold text-muted';
const td = 'px-3 py-2.5 align-middle';
const LABELS: Record<LedgerSide, Record<string, string>> = { capital: CAPITAL_KIND_LABEL, profit: PROFIT_KIND_LABEL };

/** The ledger of one side: filters in the URL (?kind=&from=&to=&page=), newest first, running balance after every row. */
export function LedgerPanel({ side }: { side: LedgerSide }) {
  const [params, setParams] = useSearchParams();
  const labels = LABELS[side];
  const kind = params.get('kind');
  const kindOk = kind && kind in labels ? kind : null;
  const fromDay = isDay(params.get('from')) ? params.get('from') : null;
  const toDay = isDay(params.get('to')) ? params.get('to') : null;
  const page = Math.max(1, Number(params.get('page')) || 1);

  const patch = (changes: Record<string, string | null>, resetPage = true) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      for (const [k, v] of Object.entries(changes)) (v === null || v === '' ? n.delete(k) : n.set(k, v));
      if (resetPage) n.delete('page');
      return n;
    }, { replace: true });

  const q = useLedger(side, {
    ...(kindOk ? { kind: kindOk } : {}),
    ...(fromDay ? { from: dayStartIso(fromDay) } : {}),
    ...(toDay ? { to: nextDayStartIso(toDay) } : {}),
    page, pageSize: PAGE_SIZE,
  });
  const rows = (q.data?.rows ?? []) as Array<CapitalEntry | ProfitEntry>;
  const total = q.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const filtered = !!(kindOk || fromDay || toDay);

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-end gap-3 border-b border-border p-3">
        <label className="text-xs text-muted">النوع
          <Select aria-label="تصفية بنوع الحركة" className="mt-1 w-48" value={kindOk ?? ''} onChange={(e) => patch({ kind: e.target.value || null })}>
            <option value="">كل الحركات</option>
            {Object.entries(labels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </label>
        <label className="text-xs text-muted">من تاريخ
          <Input type="date" aria-label="من تاريخ" className="mt-1 w-44" value={fromDay ?? ''} onChange={(e) => patch({ from: e.target.value || null })} />
        </label>
        <label className="text-xs text-muted">إلى تاريخ
          <Input type="date" aria-label="إلى تاريخ" className="mt-1 w-44" value={toDay ?? ''} onChange={(e) => patch({ to: e.target.value || null })} />
        </label>
        {filtered && <Button variant="ghost" onClick={() => setParams({}, { replace: true })}>مسح الفلاتر</Button>}
      </div>

      {q.isError ? <p role="alert" className="p-10 text-center text-danger">تعذّر تحميل الحركات: {q.error.message}</p>
        : q.isPending ? <p className="p-10 text-center text-muted">جارٍ التحميل…</p>
        : rows.length === 0 ? <div className="p-12 text-center"><p className="font-semibold">{filtered ? 'لا توجد حركات مطابقة' : 'لا توجد حركات بعد'}</p><p className="mt-1 text-sm text-muted">{filtered ? 'جرّب تغيير الفلاتر' : 'ستظهر هنا كل حركة تدخل أو تخرج'}</p></div>
        : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="border-b border-border bg-background/70">
                <tr><th scope="col" className={th}>التاريخ</th><th scope="col" className={th}>الحركة</th><th scope="col" className={th}>ملاحظة</th><th scope="col" className={th}>المبلغ</th><th scope="col" className={th}>الرصيد بعدها</th></tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className={`${td} whitespace-nowrap text-xs text-muted`}>{formatDateTime(r.createdAt)}</td>
                    <td className={td}>
                      <div className="font-semibold">{labels[r.kind] ?? r.kind}</div>
                      {r.refLabel && <div className="text-xs text-muted">{r.refLabel}</div>}
                    </td>
                    <td className={`${td} text-muted`}>{r.note ?? '—'}</td>
                    <td className={`${td} font-bold ${r.amount > 0 ? 'text-success' : 'text-danger'}`} dir="ltr">{r.amount > 0 ? '+' : ''}{formatEgp(r.amount)}</td>
                    <td className={`${td} font-semibold`}>{formatEgp(r.balanceAfter)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

      {total > 0 && (
        <div className="flex items-center justify-between border-t border-border px-4 py-2.5 text-sm text-muted">
          <span>{(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} من {total}</span>
          <div className="flex items-center gap-1">
            <Button size="icon" variant="ghost" aria-label="الصفحة السابقة" disabled={page <= 1} onClick={() => patch({ page: String(page - 1) }, false)}><ChevronRight size={18} /></Button>
            <span className="px-2">صفحة {page} / {pages}</span>
            <Button size="icon" variant="ghost" aria-label="الصفحة التالية" disabled={page >= pages} onClick={() => patch({ page: String(page + 1) }, false)}><ChevronLeft size={18} /></Button>
          </div>
        </div>
      )}
    </Card>
  );
}
