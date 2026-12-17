import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CloudDownload, History, Loader2, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { syncApi, type SyncConflict, type SyncStatus } from '@/api/sync';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { formatDateTime } from '@/lib/dates';
import { formatEgp } from '@/lib/money';
import { bootstrapLine, changed, columnLabel, lastRunLine, pairingExpiryLine, recentLine, RECENT_DIRECTION, rejectedLine, reviewLine, subject, shownValue, TABLE_LABEL } from '../lib/syncLabels';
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
  // Fast only while something is actually moving (pairing/transfer); idle polling every 5s
  // re-rendered the whole card and kept the backend busy for nothing.
  const status = useQuery({
    queryKey: ['sync', 'status'] as const, queryFn: syncApi.status,
    refetchInterval: (query) => (['pairing', 'bootstrapping', 'verifying'].includes(query.state.data?.bootstrap?.state ?? '') ? 2_000 : 15_000),
  });
  const recent = useQuery({ queryKey: ['sync', 'recent'] as const, queryFn: syncApi.recent });
  const notices = useQuery({ queryKey: ['sync', 'notices'] as const, queryFn: syncApi.notices });
  const dropped = useQuery({ queryKey: ['sync', 'dropped'] as const, queryFn: syncApi.dropped });
  const reports = useQuery({ queryKey: ['sync', 'reports'] as const, queryFn: syncApi.reports });
  const [later, setLater] = useState<number[]>([]);
  const [busy, setBusy] = useState<number | null>(null);
  // linking a phone / recovering this computer / the review log: each action waits for the answer before it says anything
  const [linkBusy, setLinkBusy] = useState<'pairing' | 'recovery' | 'saved' | 'review' | null>(null);
  const [pairingConfirm, setPairingConfirm] = useState(false);
  const [recoveryInput, setRecoveryInput] = useState('');
  const bootstrap = status.data?.bootstrap ?? null;
  const boot = bootstrapLine(bootstrap);
  const reviewCount = status.data?.review;
  const review = useQuery({
    queryKey: ['sync', 'review'] as const, queryFn: syncApi.review,
    enabled: status.data != null && (reviewCount === undefined || reviewCount > 0),
  });
  // the pairing code counts down on screen; the status poll alone would leave a stale «فاضل» between answers
  const [now, setNow] = useState(() => new Date());
  const pairingCode = bootstrap?.pairingCode ?? null;
  useEffect(() => {
    if (!pairingCode) return;
    const t = setInterval(() => setNow(new Date()), 5_000);
    return () => clearInterval(t);
  }, [pairingCode]);
  const expiryLine = pairingCode ? pairingExpiryLine(bootstrap?.pairingExpiresAt, now) : null;
  const codeExpired = Boolean(pairingCode && bootstrap?.pairingExpiresAt && new Date(bootstrap.pairingExpiresAt).getTime() <= now.getTime());
  const canPair = bootstrap != null && ['unpaired', 'pairing', 'verified', 'verify-failed'].includes(bootstrap.state);

  const startPairing = async (): Promise<void> => {
    setLinkBusy('pairing');
    try {
      const r = await syncApi.startPairing();
      setPairingConfirm(false);
      setNow(new Date());
      // the code the server just gave us, on screen at once; the next status poll replaces it with the server's own word
      qc.setQueryData<SyncStatus>(['sync', 'status'], (prev) => (prev?.bootstrap
        ? { ...prev, bootstrap: { ...prev.bootstrap, state: 'pairing', detail: null, pairingCode: r.code, pairingExpiresAt: r.expiresAt } }
        : prev));
      toast.success('الكود ظهر — اكتبه على الموبايل الجديد');
      await qc.invalidateQueries({ queryKey: ['sync', 'status'] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'تعذّر عرض كود الربط');
    } finally { setLinkBusy(null); }
  };

  const confirmSaved = async (): Promise<void> => {
    setLinkBusy('saved');
    try {
      await syncApi.confirmRecoverySaved();
      toast.success('تمام، الكود مش هيظهر تاني');
      await qc.invalidateQueries({ queryKey: ['sync', 'status'] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'تعذّر تسجيل إنك حفظت الكود');
    } finally { setLinkBusy(null); }
  };

  const recover = async (): Promise<void> => {
    const code = recoveryInput.trim();
    if (code.length < 8) { toast.error('اكتب كود الاسترجاع كامل زي ما كتبته'); return; }
    setLinkBusy('recovery');
    try {
      await syncApi.recover(code);
      setRecoveryInput('');
      // the new one-time code arrives with the status; fetch it before saying anything, so it is on screen when he reads this
      await qc.invalidateQueries({ queryKey: ['sync', 'status'] });
      toast.success('رجع الربط للكومبيوتر ده. اكتب كود الاسترجاع الجديد اللي ظهر، واربط الموبايل من جديد.');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'تعذّر الاسترجاع بالكود ده');
    } finally { setLinkBusy(null); }
  };

  const markReviewSeen = async (): Promise<void> => {
    setLinkBusy('review');
    try {
      const r = await syncApi.reviewSeen();
      toast.success(r.seen > 0 ? 'تمام، اتعلّم عليهم إنك شفتهم' : 'مفيش حاجة جديدة تتشاف');
      await qc.invalidateQueries({ queryKey: ['sync', 'review'] });
      await qc.invalidateQueries({ queryKey: ['sync', 'status'] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'تعذّر تعليم السجل');
    } finally { setLinkBusy(null); }
  };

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
        الشغل اللي بتعمله على الكومبيوتر بيروح للموبايل، واللي بيتعمل على الموبايل بيرجع للكومبيوتر — وهي مفتوحة على الجهازين، بيوصل لوحده من غير ما تعمل حاجة. لو نفس الحاجة اتغيرت على الجهازين، اللي يوصل الأول هو اللي يفضل، والتاني بيتحفظ في السجل تحت عشان تشوفه.
      </p>

      {/* Where linking stands, and the one action that belongs to it: a pairing code, or recovery when this
          computer is not the authorised one. The one-time recovery code sits above everything until he confirms
          he wrote it down — it is the only way back after a format. */}
      {status.data?.signedIn === false ? (
        <div className="mt-3 rounded-xl border border-warning/50 p-3">
          <p className="text-sm font-bold text-warning">الحساب مفصول — المزامنة واقفة</p>
          <p className="mt-1 text-xs leading-6 text-muted">مش هيتبعت ولا هيوصل أي حاجة، وأول نقلة مش هتكمل لوحدها، لحد ما تربط حساب Google تاني من كارت النسخ الاحتياطي.</p>
        </div>
      ) : null}
      {boot && bootstrap ? (
        <div className={`mt-3 rounded-xl border p-3 ${boot.tone === 'warn' ? 'border-warning/50' : 'border-border'}`}>
          <p className={`text-sm font-bold ${boot.tone === 'warn' ? 'text-warning' : ''}`}>{boot.title}</p>
          <p className="mt-1 text-xs leading-6 text-muted">{boot.text}</p>
          {status.data?.signedIn !== false && ['pairing', 'bootstrapping', 'verifying'].includes(bootstrap.state) ? (
            <div className="mt-3">
              <p className="flex items-center gap-2 text-xs font-bold">
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                {bootstrap.state === 'pairing'
                  ? 'مستنيين الموبايل يكتب الكود…'
                  : bootstrap.state === 'verifying'
                    ? 'بنتأكد من اللي وصل الموبايل سجل سجل…'
                    : bootstrap.chunksTotal > 0
                      ? `الموبايل استلم: جزء ${Math.min(bootstrap.chunksDone, bootstrap.chunksTotal)} من ${bootstrap.chunksTotal}`
                      : 'بنجهّز بيانات المحل للإرسال…'}
              </p>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-background" role="progressbar"
                aria-valuemin={0} aria-valuemax={Math.max(bootstrap.chunksTotal, 1)}
                aria-valuenow={Math.min(bootstrap.chunksDone, Math.max(bootstrap.chunksTotal, 1))}>
                <div className="h-full bg-primary transition-[width] duration-500"
                  style={{ width: `${bootstrap.chunksTotal > 0 ? Math.min(100, Math.round((bootstrap.chunksDone / bootstrap.chunksTotal) * 100)) : 8}%` }} />
              </div>
              {bootstrap.sections?.length ? (
                <ul className="mt-2 space-y-1 text-xs leading-6">
                  {bootstrap.sections.map((sec) => (
                    <li key={sec.key} className={sec.state === 'current' ? 'font-bold' : 'text-muted'}>
                      {sec.state === 'done' ? '✓ ' : sec.state === 'current' ? '⏳ ' : '• '}
                      {sec.label}
                      {sec.state === 'done' ? ' — اتبعتت' : sec.state === 'current' ? ' — بتتبعت دلوقتي' : ' — لسه جاية'}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          {pairingCode && !codeExpired ? (
            <div className="mt-3 text-center">
              <p className="text-xs text-muted">اكتب الكود ده على الموبايل الجديد:</p>
              <p dir="ltr" className="mt-1 text-4xl font-bold tracking-[0.35em]">{pairingCode}</p>
              {expiryLine ? <p className="mt-1 text-xs text-muted">{expiryLine}</p> : null}
            </div>
          ) : null}
          {pairingCode && codeExpired && expiryLine ? <p className="mt-2 text-xs leading-6 text-warning">{expiryLine}</p> : null}

          {canPair ? (
            pairingConfirm ? (
              <div className="mt-3">
                <p className="text-xs leading-6 text-warning">أول ما الكود يظهر، أي موبايل مربوط قبل كده هيتقطع ومش هيقدر يبعت ولا يستلم. اعرض الكود بس لو الموبايل الجديد في إيدك.</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" disabled={linkBusy === 'pairing'} onClick={() => void startPairing()}>{linkBusy === 'pairing' ? 'بنعرض الكود…' : 'أيوه، اعرض كود ربط موبايل جديد'}</Button>
                  <Button size="sm" variant="ghost" disabled={linkBusy === 'pairing'} onClick={() => setPairingConfirm(false)}>لأ، سيبه</Button>
                </div>
              </div>
            ) : (
              <div className="mt-3">
                <Button size="sm" variant="outline" disabled={linkBusy === 'pairing'} onClick={() => setPairingConfirm(true)}>
                  {linkBusy === 'pairing' ? <><Loader2 size={14} className="animate-spin" aria-hidden="true" />بنعرض الكود…</>
                    : pairingCode && !codeExpired ? 'عرض كود جديد بدل ده' : 'ربط موبايل جديد'}
                </Button>
              </div>
            )
          ) : (
            <div className="mt-3">
              <Button size="sm" variant="outline" disabled>ربط موبايل جديد</Button>
              <p className="mt-1 text-[11px] leading-6 text-muted">
                {bootstrap.state === 'fenced'
                  ? 'الربط مقفول هنا لأن المحل مربوط بكومبيوتر تاني. استرجع الربط بالكود اللي تحت الأول.'
                  : 'الربط مقفول لحد ما نقلة الموبايل الحالي تخلص وتتأكد، عشان ما نقطعش النقلة في النص.'}
              </p>
            </div>
          )}

          {bootstrap.state === 'fenced' ? (
            <div className="mt-3">
              <label htmlFor="sync-recovery-code" className="text-xs font-bold">كود الاسترجاع اللي كتبته بره الجهاز</label>
              <div className="mt-1 flex flex-wrap gap-2">
                <Input
                  id="sync-recovery-code" dir="ltr" autoComplete="off" className="max-w-64 text-center tracking-widest"
                  placeholder="XXXX-XXXX-XXXX-XXXX" value={recoveryInput} maxLength={64}
                  onChange={(e) => setRecoveryInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') void recover(); }}
                />
                <Button size="sm" disabled={linkBusy === 'recovery' || recoveryInput.trim().length < 8} onClick={() => void recover()}>
                  {linkBusy === 'recovery' ? 'بنسترجع…' : 'استرجع الربط هنا'}
                </Button>
              </div>
              <p className="mt-1 text-[11px] leading-6 text-muted">بعد الاسترجاع، الكومبيوتر والموبايل القدام هيتقطعوا، وهتربط الموبايل من جديد بكود ربط. بيانات المحل اللي هنا مش هتتغير.</p>
            </div>
          ) : null}
        </div>
      ) : null}

      {bootstrap?.recoveryCodeOnce ? (
        <div className="mt-3 rounded-xl border border-warning/50 p-3">
          <p className="text-sm font-bold text-warning">اكتب كود الاسترجاع ده بره الكومبيوتر</p>
          <p dir="ltr" className="mt-2 text-center text-2xl font-bold tracking-[0.2em]">{bootstrap.recoveryCodeOnce}</p>
          <p className="mt-2 text-xs leading-6 text-muted">
            ده اللي هيرجع لك الربط لو الكومبيوتر اتفرمت أو اتغير. اكتبه على ورقة واحفظها في مكان أمين — مش هيظهر تاني بعد ما تأكد إنك كتبته، ومحدش يقدر يجيبه لك لو ضاع.
          </p>
          <div className="mt-3">
            <Button size="sm" disabled={linkBusy === 'saved'} onClick={() => void confirmSaved()}>
              {linkBusy === 'saved' ? 'بنأكد…' : 'كتبته وحفظته'}
            </Button>
          </div>
        </div>
      ) : null}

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

      {(review.data ?? []).length ? (
        <div className="mt-4">
          <h3 className="flex items-center gap-2 text-sm font-bold"><History size={16} aria-hidden="true" />سجل اللي ما اتطبقش{(reviewCount ?? 0) > 0 ? ` (${reviewCount})` : ''}</h3>
          <p className="mt-1 text-xs leading-6 text-muted">لما نفس الحاجة تتغير على الجهازين، اللي وصل الأول هو اللي بيفضل، والتاني بيتحفظ هنا عشان تشوفه. مفيش حاجة محتاجة رد منك.</p>
          <ul className="mt-2 space-y-3">
            {(review.data ?? []).slice(0, 20).map((e) => {
              const r = reviewLine(e);
              return (
                <li key={e.id} className="rounded-xl border border-border p-3">
                  <p className="text-sm font-bold">{r.title}</p>
                  <p className="mt-1 text-[11px] text-muted">{formatDateTime(e.at)}</p>
                  <p className="mt-1 text-xs leading-6 text-muted">{r.why}</p>
                  <p className="mt-1 text-xs leading-6">{r.kept}</p>
                  <p className="text-xs leading-6">{r.lost}</p>
                </li>
              );
            })}
          </ul>
          {(review.data ?? []).length > 20 ? <p className="mt-2 text-[11px] text-muted">وبنعرض أحدث 20 بس من اللي لسه ما شفتهمش.</p> : null}
          <div className="mt-3">
            <Button size="sm" variant="outline" disabled={linkBusy === 'review'} onClick={() => void markReviewSeen()}>
              {linkBusy === 'review' ? 'بنعلّم…' : 'شفتهم، علّم عليهم'}
            </Button>
          </div>
        </div>
      ) : null}
      {review.isError && (reviewCount ?? 0) > 0 ? <p className="mt-3 text-sm text-muted">فيه {(reviewCount ?? 0)} في سجل اللي ما اتطبقش، بس تعذّر قراءتهم دلوقتي.</p> : null}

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
