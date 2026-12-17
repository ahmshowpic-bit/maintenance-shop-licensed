import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CloudDownload, History, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { syncApi, type SyncConflict } from '@/api/sync';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { formatDateTime } from '@/lib/dates';
import { formatEgp } from '@/lib/money';
import { changed, columnLabel, lastRunLine, recentLine, RECENT_DIRECTION, rejectedLine, subject, shownValue, TABLE_LABEL } from '../lib/syncLabels';
import { DuplicateNotice } from '@/modules/sync/components/DuplicateBanner';

const key = ['sync', 'conflicts'] as const;

/**
 * The exchange with the phone, and the three things that need him: two devices changed the same thing, the phone
 * deleted something, or a payment was recognised as a repeat of one already counted. Nothing is overwritten or thrown
 * away behind his back; every one of them is a question with an answer.
 */
export function SyncCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: key, queryFn: syncApi.conflicts });
  // five seconds while the card is open: the counters move by themselves, so a send is visible without leaving the screen
  const status = useQuery({ queryKey: ['sync', 'status'] as const, queryFn: syncApi.status, refetchInterval: 5_000 });
  const recent = useQuery({ queryKey: ['sync', 'recent'] as const, queryFn: syncApi.recent });
  const notices = useQuery({ queryKey: ['sync', 'notices'] as const, queryFn: syncApi.notices });
  const dropped = useQuery({ queryKey: ['sync', 'dropped'] as const, queryFn: syncApi.dropped });
  const reports = useQuery({ queryKey: ['sync', 'reports'] as const, queryFn: syncApi.reports });
  const [later, setLater] = useState<number[]>([]);
  const [busy, setBusy] = useState<number | null>(null);

  const open = (q.data ?? []).filter((c) => !later.includes(c.id));
  const line = lastRunLine(status.data);
  // «مقارنة الجهازين»: this device's own numbers, so the same block read on both machines answers «which table is short?»
  // without guessing. It changes nothing.
  const [compareOpen, setCompareOpen] = useState(false);
  const compare = useQuery({ queryKey: ['sync', 'compare'] as const, queryFn: () => syncApi.compare(), enabled: compareOpen, refetchInterval: compareOpen ? 10_000 : false });
  /**
   * The listener, in one line with one number he can read out: how many changes arrived through the feed since the program
   * opened. Zero with a live feed means nothing has changed yet; zero with a dead one means sync is not instant, and the line
   * says which reason it is and what to do about it.
   */
  const lh = status.data?.listener;
  const why = status.data?.listenerWhy;
  const listenerLine = ((): { text: string; tone: 'ok' | 'warn' } | null => {
    if (lh?.state === 'live') return { text: `المستمع شغال — وصل ${lh.delivered} تغيير من غير ما تعمل حاجة`, tone: 'ok' };
    if (lh?.state === 'attaching') return { text: `المستمع بيوصل دلوقتي… (${lh.delivered} تغيير لحد الآن)`, tone: 'ok' };
    if (lh?.state === 'error') return { text: `المستمع واقف: ${lh.reason ?? 'خطأ'} — التغييرات هتوصل لما تفتح البرنامج تاني`, tone: 'warn' };
    if (why === 'no-session') return { text: 'المستمع واقف: الحساب مش مربوط على الجهاز ده. اربط حساب Google فوق عشان التغييرات توصل لوحدها.', tone: 'warn' };
    if (why === 'no-config') return { text: 'المستمع واقف: النسخة دي مش متظبطة للمزامنة.', tone: 'warn' };
    if (why === 'sdk') return { text: `المستمع واقف: ${status.data?.listenerError ?? 'تعذّر الاتصال'} — التغييرات هتوصل لما تفتح البرنامج تاني`, tone: 'warn' };
    return null;
  })();

  const answerNotice = async (id: number, choice: 'deleted-here' | 'kept'): Promise<void> => {
    setBusy(id);
    try {
      await syncApi.resolveNotice(id, choice);
      toast.success(choice === 'deleted-here' ? 'تم شيله من عندك كمان' : 'سبناه زي ما هو');
      await qc.invalidateQueries({ queryKey: ['sync', 'notices'] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'تعذّر تسجيل الاختيار');
    } finally { setBusy(null); }
  };

  const dismiss = async (id: number): Promise<void> => {
    setBusy(id);
    try {
      await syncApi.dismissSuspect(id);
      toast.success('تمام، دي دفعتين');
      await qc.invalidateQueries({ queryKey: ['sync', 'dropped'] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'تعذّر تسجيل الاختيار');
    } finally { setBusy(null); }
  };

  const answer = async (c: SyncConflict, choice: 'local' | 'remote' | 'dropped'): Promise<void> => {
    setBusy(c.id);
    try {
      await syncApi.resolve(c.id, choice);
      toast.success(choice === 'remote' ? 'تم أخذ قيمة الموبايل' : 'تم الاحتفاظ بقيمة الكومبيوتر');
      await qc.invalidateQueries({ queryKey: key });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'تعذّر تسجيل الاختيار');
    } finally { setBusy(null); }
  };

  const restore = async (id: number): Promise<void> => {
    setBusy(id);
    try {
      await syncApi.restoreDropped(id);
      toast.success('تم تسجيلها دفعة تانية');
      await qc.invalidateQueries({ queryKey: ['sync', 'dropped'] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'تعذّر تسجيل الدفعة');
    } finally { setBusy(null); }
  };

  return (
    <Card className="p-4">
      <h2 className="flex items-center gap-2 text-lg font-bold"><CloudDownload size={18} aria-hidden="true" />المزامنة مع الموبايل</h2>
      <p className="mt-1 text-xs leading-6 text-muted">
        الشغل اللي بتعمله على الكومبيوتر بيروح للموبايل، واللي بيتعمل على الموبايل بيرجع للكومبيوتر — وهي مفتوحة على الجهازين، بيوصل لوحده من غير ما تعمل حاجة. لو نفس الحاجة اتغيرت على الجهازين، مش بنختار عنك: بنسألك.
      </p>

      {line ? <p className={`mt-2 text-xs leading-6 ${line.tone === 'warning' ? 'text-warning' : 'text-muted'}`}>{line.text}</p> : null}

      {/* The two devices, side by side: the five numbers the home screen shows, then every table with how many rows it holds
          here and how many of those say the same thing twice. A difference in one number plus a table with duplicates is the
          whole diagnosis. */}
      <div className="mt-3">
        <Button size="sm" variant="outline" onClick={() => setCompareOpen((v) => !v)}>{compareOpen ? 'إخفاء مقارنة الجهازين' : 'مقارنة الجهازين'}</Button>
        {compareOpen && (
          <div className="mt-2 rounded-lg border border-border p-3 text-xs leading-6">
            {compare.isError ? <p className="text-warning">تعذّرت قراءة أرقام الجهاز. جرّب تاني بعد شوية.</p> : null}
            {compare.data && (
              <>
                <p className="text-muted">أرقام الجهاز ده لوحده. افتح نفس الشاشة على الموبايل وقارن السطر بسطر.</p>
                <table className="mt-2 w-full text-start">
                  <tbody>
                    {[['الأرباح', compare.data.money.profit], ['الدرج', compare.data.money.drawer], ['قيمة المخزون', compare.data.money.stockValue], ['المتبقي عند العملاء', compare.data.money.customerRemaining], ['مستحقات الموردين', compare.data.money.supplierDue]].map(([label, value]) => (
                      <tr key={String(label)}><td className="py-0.5 text-muted">{label}</td><td className="py-0.5 font-semibold">{formatEgp(Number(value))}</td></tr>
                    ))}
                  </tbody>
                </table>
                <table className="mt-3 w-full text-start">
                  <thead><tr className="text-muted"><th className="py-0.5">الجدول</th><th className="py-0.5">صفوف</th><th className="py-0.5">مكرر</th></tr></thead>
                  <tbody>
                    {compare.data.tables.filter((t) => t.rows > 0 || t.duplicates > 0).map((t) => (
                      <tr key={t.tbl} className={t.duplicates > 0 ? 'text-warning' : undefined}>
                        <td className="py-0.5">{TABLE_LABEL[t.tbl] ?? t.tbl}</td>
                        <td className="py-0.5">{t.rows}</td>
                        <td className="py-0.5">{t.duplicates}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="mt-2 text-muted">مكرر = صفوف بتقول نفس الحاجة أكتر من مرة. لو الرقم ده مش صفر على جهاز، المشكلة مش صف ناقص.</p>
              </>
            )}
          </div>
        )}
      </div>
      {listenerLine ? <p className={`mt-2 text-xs leading-6 ${listenerLine.tone === 'warn' ? 'text-warning' : 'text-muted'}`}>{listenerLine.text}</p> : null}

      {q.isError ? <p className="mt-3 text-sm text-muted">تعذّر قراءة قائمة الأسئلة.</p> : null}

      {(dropped.data ?? []).length ? (
        <div className="mt-4">
          <h3 className="flex items-center gap-2 text-sm font-bold"><TriangleAlert size={16} aria-hidden="true" />دفعات متكررة</h3>
          <ul className="mt-2 space-y-3">
            {(dropped.data ?? []).map((d) => (
              <li key={`d${d.id}`} className="rounded-xl border border-border p-3">
                <p className="text-sm font-bold">{TABLE_LABEL[d.tbl] ?? 'دفعة'}{d.label ? `: ${d.label}` : ''} — {formatEgp(d.amount)}</p>
                {d.kind === 'suspect' ? (
                  <>
                    <p className="mt-1 text-xs leading-6 text-muted">
                      في دفعة تانية بنفس المبلغ على نفس الجهاز: {d.aAt ? formatDateTime(d.aAt) : ''} و{d.bAt ? formatDateTime(d.bAt) : ''}. الاتنين محسوبين زي ما هما، ولو دول دفعة واحدة تقدر تشيل واحدة من الجهاز.
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" disabled={busy === d.id} onClick={() => void dismiss(d.id)}>دي دفعتين</Button>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="mt-1 text-xs leading-6 text-muted">
                      الدفعة دي طلعت نفس دفعة تانية بنفس المبلغ ونفس الوقت، فاتحسبت مرة واحدة. لو دي كانت دفعة حقيقية، سجّلها تاني.
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" disabled={busy === d.id} onClick={() => void restore(d.id)}>دي كانت دفعة تانية</Button>
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {(notices.data ?? []).length ? (
        <div className="mt-4">
          <h3 className="flex items-center gap-2 text-sm font-bold"><TriangleAlert size={16} aria-hidden="true" />الموبايل شال</h3>
          <ul className="mt-2 space-y-3">
            {(notices.data ?? []).map((n) => (
              <li key={`n${n.id}`} className="rounded-xl border border-border p-3">
                <p className="text-sm font-bold">{TABLE_LABEL[n.tbl] ?? 'بيانات'}{n.label ? `: ${n.label}` : ''}</p>
                <p className="mt-1 text-xs leading-6 text-muted">الموبايل شال الحاجة دي. لسه موجودة عندك زي ما هي، وانت اللي تقرر.</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" disabled={busy === n.id} onClick={() => void answerNotice(n.id, 'deleted-here')}>شيلها من عندي كمان</Button>
                  <Button size="sm" variant="outline" disabled={busy === n.id} onClick={() => void answerNotice(n.id, 'kept')}>سيبها</Button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {open.length ? (
        <div className="mt-4">
          <h3 className="flex items-center gap-2 text-sm font-bold"><TriangleAlert size={16} aria-hidden="true" />{changed(open.length)}</h3>
          {(status.data?.waiting ?? 0) > 0 ? (
            <p className="mt-1 text-[11px] leading-6 text-muted">
              {(status.data?.waiting ?? 0) === 1 ? 'فيه حركة مستنية' : `فيه ${status.data?.waiting} حاجات مستنية`} لحد ما توصل الحاجة اللي بتشاور عليها — هتتنقل لوحدها، مفيش حاجة تتعمل.
            </p>
          ) : null}
          {(status.data?.conflicts ?? 0) > open.length ? (
            <p className="mt-1 text-[11px] leading-6 text-muted">
              وفيه {(status.data?.conflicts ?? 0) - open.length} كمان — بنعرض الأحدث بس، وكلهم محفوظين وتقدر تجاوبهم واحد ورا التاني.
            </p>
          ) : null}
          <ul className="mt-2 space-y-3">
            {open.map((c) => (c.reason === 'rejected' ? (
              // A row the database refused: he is told which row, from which device, and why — and «جرّبه تاني» applies it.
              <li key={c.id} className="rounded-xl border border-border p-3">
                <p className="text-sm font-bold">{subject(c)}</p>
                <p className="mt-1 text-[11px] text-muted">{formatDateTime(c.at)}</p>
                <p className="mt-2 text-xs leading-6">{rejectedLine(c)}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" disabled={busy === c.id} onClick={() => void answer(c, 'remote')}>جرّبه تاني</Button>
                </div>
                <div className="mt-1">
                  <Button size="sm" variant="ghost" disabled={busy === c.id} onClick={() => setLater((x) => [...x, c.id])}>بعدين</Button>
                </div>
              </li>
            ) : (
              <li key={c.id} className="rounded-xl border border-border p-3">
                <p className="text-sm font-bold">{subject(c)}</p>
                <p className="mt-1 text-[11px] text-muted">{formatDateTime(c.at)}</p>
                <dl className="mt-2 space-y-2">
                  {c.fields.map((f) => (
                    <div key={f.column}>
                      <dt className="text-xs font-bold">{columnLabel(f.column)}</dt>
                      <dd className="mt-1 text-xs leading-6">
                        <span className="text-muted">على الكومبيوتر:</span> {shownValue(f.column, f.local)}
                        <br />
                        <span className="text-muted">على الموبايل:</span> {shownValue(f.column, f.remote)}
                      </dd>
                    </div>
                  ))}
                </dl>
                {/* the two real choices stay together; «بعدين» is always last and on its own */}
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" disabled={busy === c.id} onClick={() => void answer(c, 'local')}>احتفظ بقيمة الكومبيوتر</Button>
                  <Button size="sm" variant="outline" disabled={busy === c.id} onClick={() => void answer(c, 'remote')}>خد قيمة الموبايل</Button>
                </div>
                <div className="mt-1">
                  <Button size="sm" variant="ghost" disabled={busy === c.id} onClick={() => setLater((x) => [...x, c.id])}>بعدين</Button>
                </div>
              </li>
            )))}
          </ul>
        </div>
      ) : null}

      {(reports.data ?? []).length ? (
        <div className="mt-4">
          <h3 className="flex items-center gap-2 text-sm font-bold"><TriangleAlert size={16} aria-hidden="true" />حاجات اترجعت</h3>
          <ul className="mt-2 space-y-1">
            {(reports.data ?? []).slice(0, 8).map((r) => (
              <li key={r.id} className="text-xs leading-6">
                <span className="block">{r.detail}</span>
                <span className="block text-[11px] text-muted">{formatDateTime(r.at)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <DuplicateNotice />

      {(recent.data ?? []).length ? (
        <div className="mt-4">
          <h3 className="flex items-center gap-2 text-sm font-bold"><History size={16} aria-hidden="true" />آخر اللي اتحرك بين الجهازين</h3>
          <ul className="mt-2 space-y-1">
            {(recent.data ?? []).slice(0, 8).map((r) => (
              <li key={r.key} className="text-xs leading-6">
                <span className="block">{recentLine(r)}</span>
                <span className="block text-[11px] text-muted">{RECENT_DIRECTION[r.direction]} · {formatDateTime(r.at)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Card>
  );
}
