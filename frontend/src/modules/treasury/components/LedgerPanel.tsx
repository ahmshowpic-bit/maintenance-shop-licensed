import { CAPITAL_KIND_LABEL, PROFIT_KIND_LABEL, type CapitalEntry, type ProfitEntry } from '@shared/types/treasury';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Fragment, useState } from 'react';
import { AppLink as Link } from '@/components/AppLink';
import { useSearchParams } from 'react-router-dom';
import type { LedgerSide } from '@/api/treasury';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input, Select } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { formatTime } from '@/lib/dates';
import { formatEgp } from '@/lib/money';
import { SignedMoney } from '@/components/SignedMoney';
import { useLedger } from '../hooks/useTreasury';
import { dayLabel, groupByDay, visibleNote } from '../lib/ledger';
import { kindVisual } from '../lib/ledgerKinds';
import { cairoDay, dayStartIso, isDay, matchPreset, nextDayStartIso, presetRange, RANGE_PRESET_LABEL, type RangePreset } from '../lib/range';
import { ErrorState } from '@/components/ErrorState';

const PAGE_SIZE = 30;
const th = 'whitespace-nowrap px-3 py-2.5 text-start text-xs font-bold text-muted';
const td = 'px-3 py-2.5 align-middle';
const LABELS: Record<LedgerSide, Record<string, string>> = { capital: CAPITAL_KIND_LABEL, profit: PROFIT_KIND_LABEL };
const PRESETS = Object.keys(RANGE_PRESET_LABEL) as RangePreset[];


/** `compact` (the profits page) keeps only what is needed to read it: movement, amount, time. The note sits under the movement and the running balance is left out.
 *  The ledger of one side: quick date ranges + kind filter in the URL (?kind=&from=&to=&page=), newest first, grouped by day, running balance after every row. */
export function LedgerPanel({ side, compact = false }: { side: LedgerSide; compact?: boolean }) {
  const [params, setParams] = useSearchParams();
  const labels = LABELS[side];
  const kind = params.get('kind');
  const kindOk = kind && kind in labels ? kind : null;
  const fromDay = isDay(params.get('from')) ? params.get('from') : null;
  const toDay = isDay(params.get('to')) ? params.get('to') : null;
  const page = Math.max(1, Number(params.get('page')) || 1);
  const today = cairoDay(Date.now());
  const preset = matchPreset(fromDay, toDay, today);
  const [customOpen, setCustomOpen] = useState(false);

  const patch = (changes: Record<string, string | null>, resetPage = true) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      for (const [k, v] of Object.entries(changes)) (v === null || v === '' ? n.delete(k) : n.set(k, v));
      if (resetPage) n.delete('page');
      return n;
    }, { replace: true });

  const choosePreset = (p: RangePreset) => { const r = presetRange(p, today); setCustomOpen(false); patch({ from: r.from, to: r.to }); };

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
  const groups = groupByDay(rows);
  const showCustom = customOpen || preset === 'custom';

  return (
    <Card className="overflow-hidden">
      <div className="space-y-3 border-b border-border p-3">
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="الفترة" className="flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button key={p} type="button" aria-pressed={preset === p} onClick={() => choosePreset(p)}
                className={cn('rounded-full border px-3.5 py-1.5 text-sm font-semibold transition-colors',
                  preset === p ? 'border-primary bg-primary text-white' : 'border-border bg-card text-muted hover:border-primary/50 hover:text-foreground')}>{RANGE_PRESET_LABEL[p]}</button>
            ))}
            <button type="button" aria-pressed={showCustom} onClick={() => setCustomOpen((o) => !o)}
              className={cn('rounded-full border px-3.5 py-1.5 text-sm font-semibold transition-colors',
                showCustom ? 'border-primary bg-primary-soft text-primary' : 'border-border bg-card text-muted hover:border-primary/50 hover:text-foreground')}>فترة مخصصة</button>
          </div>
          <Select aria-label="تصفية بنوع الحركة" className="ms-auto w-48" value={kindOk ?? ''} onChange={(e) => patch({ kind: e.target.value || null })}>
            <option value="">كل الحركات</option>
            {Object.entries(labels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
          {filtered && <Button variant="ghost" onClick={() => { setCustomOpen(false); setParams({}, { replace: true }); }}>مسح الفلاتر</Button>}
        </div>
        {showCustom && (
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-xs text-muted">من تاريخ
              <Input type="date" aria-label="من تاريخ" className="mt-1 w-44" value={fromDay ?? ''} onChange={(e) => patch({ from: e.target.value || null })} />
            </label>
            <label className="text-xs text-muted">إلى تاريخ
              <Input type="date" aria-label="إلى تاريخ" className="mt-1 w-44" value={toDay ?? ''} onChange={(e) => patch({ to: e.target.value || null })} />
            </label>
          </div>
        )}
      </div>

      {q.isError ? <ErrorState title="تعذّر تحميل الحركات." error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />
        : q.isPending ? <p className="p-10 text-center text-muted">جارٍ التحميل…</p>
        : rows.length === 0 ? <div className="p-12 text-center"><p className="font-semibold">{filtered ? 'لا توجد حركات مطابقة' : 'لا توجد حركات بعد'}</p><p className="mt-1 text-sm text-muted">{filtered ? 'غيّر عوامل التصفية' : 'ستظهر هنا كل حركة واردة أو صادرة'}</p></div>
        : (
          <div className="overflow-x-auto">
            <table className={cn('w-full text-sm', compact ? 'min-w-[520px]' : 'min-w-[720px]')}>
              <thead className="border-b border-border bg-background/70">
                {compact
                  ? <tr><th scope="col" className={th}>الحركة</th><th scope="col" className={th}>المبلغ</th><th scope="col" className={th}>الوقت</th></tr>
                  : <tr><th scope="col" className={th}>الحركة</th><th scope="col" className={th}>الوقت</th><th scope="col" className={th}>ملاحظة</th><th scope="col" className={th}>المبلغ</th><th scope="col" className={th}>الرصيد بعدها</th></tr>}
              </thead>
              <tbody>
                {groups.map((g, gi) => {
                  // a day split across two pages would show a misleading partial total, so the cut-off edges show none
                  const partial = (gi === 0 && page > 1) || (gi === groups.length - 1 && page < pages);
                  return (
                    <Fragment key={g.day}>
                      <tr className="border-y border-border bg-background/80">
                        <th scope="colgroup" colSpan={compact ? 2 : 3} className="px-3 py-2 text-start text-sm font-bold">{dayLabel(g.day, today)}</th>
                        <td colSpan={compact ? 1 : 2} className={cn('px-3 py-2 text-xs font-bold', g.net > 0 ? 'text-success' : g.net < 0 ? 'text-danger' : 'text-muted')}>
                          {partial ? '' : compact ? <SignedMoney amount={g.net} /> : <>صافي اليوم <SignedMoney amount={g.net} /></>}
                        </td>
                      </tr>
                      {g.rows.map((r) => {
                        const v = kindVisual(r.kind);
                        const note = visibleNote(r.note, r.refLabel);
                        return (
                          <tr key={r.id} className="border-b border-border last:border-b-0">
                            <td className={td}>
                              <div className="flex items-center gap-2.5">
                                <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-full', v.chip)} aria-hidden="true"><v.Icon size={16} /></span>
                                <div>
                                  <div className="font-semibold">{labels[r.kind] ?? r.kind}</div>
                                  {r.refLabel && (r.refType === 'repair' && r.refId
                                    ? <Link to={`/repairs?open=${r.refId}`} className="ltr text-xs font-semibold text-primary hover:underline">{r.refLabel}</Link>
                                    : <div className="text-xs text-muted">{r.refLabel}</div>)}
                                  {compact && note && <div className="text-xs text-muted">{note}</div>}
                                </div>
                              </div>
                            </td>
                            {compact ? (
                              <>
                                <td className={`${td} font-bold ${r.amount > 0 ? 'text-success' : 'text-danger'}`}><SignedMoney amount={r.amount} /></td>
                                <td className={`${td} whitespace-nowrap text-xs text-muted`}>{formatTime(r.createdAt)}</td>
                              </>
                            ) : (
                              <>
                                <td className={`${td} whitespace-nowrap text-xs text-muted`}>{formatTime(r.createdAt)}</td>
                                <td className={`${td} text-muted`}>{note ?? '—'}</td>
                                <td className={`${td} font-bold ${r.amount > 0 ? 'text-success' : 'text-danger'}`}><SignedMoney amount={r.amount} /></td>
                                <td className={`${td} font-semibold`}>{formatEgp(r.balanceAfter)}</td>
                              </>
                            )}
                          </tr>
                        );
                      })}
                    </Fragment>
                  );
                })}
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
