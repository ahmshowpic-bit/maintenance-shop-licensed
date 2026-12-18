import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CloudDownload, History, Loader2, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { syncApi, type SyncConflict, type SyncStatus } from '@/api/sync';
import { settingsApi } from '@/api/settings';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { formatDateTime } from '@/lib/dates';
import { formatEgp } from '@/lib/money';
import { userErrorText } from '@/lib/userError';
import { bootstrapLine, changed, columnLabel, lastRunLine, pairingExpiryLine, peerPresenceLine, recentLine, RECENT_DIRECTION, rejectedLine, reviewLine, subject, shownValue, TABLE_LABEL } from '../lib/syncLabels';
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
    refetchInterval: (query) => (query.state.data?.bootstrap?.reconciling || ['pairing', 'bootstrapping', 'verifying'].includes(query.state.data?.bootstrap?.state ?? '') ? 2_000 : 15_000),
  });
  const recent = useQuery({ queryKey: ['sync', 'recent'] as const, queryFn: syncApi.recent });
  const notices = useQuery({ queryKey: ['sync', 'notices'] as const, queryFn: syncApi.notices });
  const dropped = useQuery({ queryKey: ['sync', 'dropped'] as const, queryFn: syncApi.dropped });
  const reports = useQuery({ queryKey: ['sync', 'reports'] as const, queryFn: syncApi.reports });
  const [later, setLater] = useState<number[]>([]);
  const [busy, setBusy] = useState<number | null>(null);
  // linking a phone / recovering this computer / the review log: each action waits for the answer before it says anything
  const [linkBusy, setLinkBusy] = useState<'pairing' | 'recovery' | 'saved' | 'review' | 'reports' | null>(null);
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
  // The status poll is the heartbeat: when its counts (or last run) move, refresh the lists
  // they describe, so a question that arrives while Settings is open appears without reopening.
  const statusMark = status.data
    ? `${status.data.conflicts}|${status.data.notices}|${status.data.dropped}|${status.data.review ?? 0}|${status.data.last?.at ?? ''}`
    : '';
  const seenMark = useRef('');
  useEffect(() => {
    if (!statusMark) return;
    if (seenMark.current && seenMark.current !== statusMark) {
      for (const k of [['sync', 'conflicts'], ['sync', 'notices'], ['sync', 'dropped'], ['sync', 'reports'], ['sync', 'recent'], ['sync', 'duplicates'], ['sync', 'review']] as const) {
        void qc.invalidateQueries({ queryKey: k });
      }
    }
    seenMark.current = statusMark;
  }, [statusMark, qc]);

  const expiryLine = pairingCode ? pairingExpiryLine(bootstrap?.pairingExpiresAt, now) : null;
  const codeExpired = Boolean(pairingCode && bootstrap?.pairingExpiresAt && new Date(bootstrap.pairingExpiresAt).getTime() <= now.getTime());
  const signedIn = status.data?.signedIn !== false;
  const canPair = signedIn && bootstrap != null && ['unpaired', 'pairing', 'verified', 'verify-failed'].includes(bootstrap.state);
  const [relinkBusy, setRelinkBusy] = useState(false);
  const relink = async (): Promise<void> => {
    setRelinkBusy(true);
    try {
      await settingsApi.cloudLink();
      toast.success('أكمل الموافقة في المتصفح لإتمام إعادة الربط.');
      await qc.invalidateQueries({ queryKey: ['sync', 'status'] });
      await qc.invalidateQueries({ queryKey: ['settings', 'cloud-backup'] });
    } catch (e) {
      toast.error(userErrorText(e, 'تعذّرت إعادة ربط حساب Google. حاول مرة أخرى.'));
    } finally { setRelinkBusy(false); }
  };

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
      toast.success('ظهر الكود. أدخله على الهاتف الجديد.');
      await qc.invalidateQueries({ queryKey: ['sync', 'status'] });
    } catch (e) {
      toast.error(userErrorText(e, 'تعذّر عرض كود الربط. حاول مرة أخرى.'));
    } finally { setLinkBusy(null); }
  };

  const confirmSaved = async (): Promise<void> => {
    setLinkBusy('saved');
    try {
      await syncApi.confirmRecoverySaved();
      toast.success('تم الحفظ. لن يظهر الكود مرة أخرى.');
      await qc.invalidateQueries({ queryKey: ['sync', 'status'] });
    } catch (e) {
      toast.error(userErrorText(e, 'تعذّر تسجيل حفظ الكود. حاول مرة أخرى.'));
    } finally { setLinkBusy(null); }
  };

  const recover = async (): Promise<void> => {
    const code = recoveryInput.trim();
    if (code.length < 8) { toast.error('أدخل كود الاسترجاع كاملًا كما كتبته.'); return; }
    setLinkBusy('recovery');
    try {
      await syncApi.recover(code);
      setRecoveryInput('');
      // the new one-time code arrives with the status; fetch it before saying anything, so it is on screen when he reads this
      await qc.invalidateQueries({ queryKey: ['sync', 'status'] });
      toast.success('استُعيد الربط على هذا الحاسوب. اكتب كود الاسترجاع الجديد الظاهر، ثم اربط الهاتف من جديد.');
    } catch (e) {
      toast.error(userErrorText(e, 'تعذّر الاسترجاع بهذا الكود. تحقق منه وحاول مرة أخرى.'));
    } finally { setLinkBusy(null); }
  };

  const markReviewSeen = async (): Promise<void> => {
    setLinkBusy('review');
    try {
      const r = await syncApi.reviewSeen();
      toast.success(r.seen > 0 ? 'تم تعليم السجل كمقروء.' : 'لا توجد عناصر جديدة.');
      await qc.invalidateQueries({ queryKey: ['sync', 'review'] });
      await qc.invalidateQueries({ queryKey: ['sync', 'status'] });
    } catch (e) {
      toast.error(userErrorText(e, 'تعذّر تعليم السجل كمقروء. حاول مرة أخرى.'));
    } finally { setLinkBusy(null); }
  };

  const markReportsSeen = async (): Promise<void> => {
    setLinkBusy('reports');
    try {
      await syncApi.reportsSeen();
      toast.success('تم تعليم الكل كمقروء.');
      await qc.invalidateQueries({ queryKey: ['sync', 'reports'] });
    } catch (e) {
      toast.error(userErrorText(e, 'تعذّر التعليم كمقروء. حاول مرة أخرى.'));
    } finally { setLinkBusy(null); }
  };

  const open = (q.data ?? []).filter((c) => !later.includes(c.id));
  const line = lastRunLine(status.data);
  // «مقارنة الجهازين»: this device's own numbers, so the same block read on both machines answers «which table is short?»
  // without guessing. It changes nothing.
  const [compareOpen, setCompareOpen] = useState(false);
  const compare = useQuery({ queryKey: ['sync', 'compare'] as const, queryFn: () => syncApi.compare(), enabled: compareOpen, refetchInterval: compareOpen ? 10_000 : false });
  /** Automatic sync in one line: whether it is running, and if not, why and what to do. */
  const lh = status.data?.listener;
  const why = status.data?.listenerWhy;
  const syncLine = ((): { text: string; tone: 'ok' | 'warn' } | null => {
    if (lh?.state === 'live') return { text: `المزامنة التلقائية تعمل. وصل ${lh.delivered} تغييرًا منذ فتح البرنامج.`, tone: 'ok' };
    if (lh?.state === 'attaching') return { text: 'جارٍ بدء المزامنة التلقائية…', tone: 'ok' };
    if (lh?.state === 'error') {
      // Linked + verified: a transient refresh failure retries silently in the
      // background; never contradict «الحساب مربوط» with a re-link warning.
      if (signedIn && bootstrap?.state === 'verified') return { text: 'المزامنة التلقائية تعمل، وتُعاد أي محاولة متعثرة تلقائيًا في الخلفية.', tone: 'ok' };
      return { text: `${userErrorText(lh.reason ?? '', 'توقفت المزامنة التلقائية.')} ستُعاد المحاولة تلقائيًا.`, tone: 'warn' };
    }
    if (why === 'no-session') {
      if (bootstrap?.state === 'verified' && bootstrap.peerOnline === true) return { text: 'جارٍ استعادة جلسة الحساب تلقائيًا، والمزامنة تستكمل دون أي خطوة.', tone: 'ok' };
      return { text: 'المزامنة التلقائية متوقفة لأن الحساب غير مربوط على هذا الجهاز. اربط حساب Google أعلاه لتصل التغييرات تلقائيًا.', tone: 'warn' };
    }
    if (why === 'no-config') return { text: 'المزامنة غير مهيأة في هذا الإصدار. حدّث البرنامج.', tone: 'warn' };
    if (why === 'sdk') return { text: `${userErrorText(status.data?.listenerError ?? '', 'تعذّر بدء المزامنة التلقائية.')} ستُعاد المحاولة تلقائيًا.`, tone: 'warn' };
    return null;
  })();

  const answerNotice = async (id: number, choice: 'deleted-here' | 'kept'): Promise<void> => {
    setBusy(id);
    try {
      await syncApi.resolveNotice(id, choice);
      toast.success(choice === 'deleted-here' ? 'تم حذفه من هذا الحاسوب أيضًا.' : 'بقي كما هو.');
      await qc.invalidateQueries({ queryKey: ['sync', 'notices'] });
    } catch (e) {
      toast.error(userErrorText(e, 'تعذّر تسجيل الاختيار. حاول مرة أخرى.'));
    } finally { setBusy(null); }
  };

  const dismiss = async (id: number): Promise<void> => {
    setBusy(id);
    try {
      await syncApi.dismissSuspect(id);
      toast.success('تم التسجيل: دفعتان منفصلتان.');
      await qc.invalidateQueries({ queryKey: ['sync', 'dropped'] });
    } catch (e) {
      toast.error(userErrorText(e, 'تعذّر تسجيل الاختيار. حاول مرة أخرى.'));
    } finally { setBusy(null); }
  };

  const answer = async (c: SyncConflict, choice: 'local' | 'remote' | 'dropped'): Promise<void> => {
    setBusy(c.id);
    try {
      await syncApi.resolve(c.id, choice);
      toast.success(choice === 'remote' ? 'تم اعتماد قيمة الهاتف.' : 'تم الاحتفاظ بقيمة الحاسوب.');
      await qc.invalidateQueries({ queryKey: key });
    } catch (e) {
      toast.error(userErrorText(e, 'تعذّر تسجيل الاختيار. حاول مرة أخرى.'));
    } finally { setBusy(null); }
  };

  const restore = async (id: number): Promise<void> => {
    setBusy(id);
    try {
      await syncApi.restoreDropped(id);
      toast.success('تم تسجيلها دفعة أخرى.');
      await qc.invalidateQueries({ queryKey: ['sync', 'dropped'] });
    } catch (e) {
      toast.error(userErrorText(e, 'تعذّر تسجيل الدفعة. حاول مرة أخرى.'));
    } finally { setBusy(null); }
  };

  return (
    <Card className="p-4">
      <h2 className="flex items-center gap-2 text-lg font-bold"><CloudDownload size={18} aria-hidden="true" />المزامنة مع الهاتف</h2>
      <p className="mt-1 text-xs leading-6 text-muted">
        تنتقل التغييرات بين الحاسوب والهاتف تلقائيًا أثناء فتح البرنامج على الجهازين. إذا تغيّر الحقل نفسه على الجهازين، تبقى القيمة التي وصلت أولًا وتُحفظ الأخرى في السجل أدناه.
      </p>

      {/* Where linking stands, and the one action that belongs to it: a pairing code, or recovery when this
          computer is not the authorised one. The one-time recovery code sits above everything until he confirms
          he wrote it down — it is the only way back after a format. */}
      {status.data?.signedIn === false && bootstrap?.state === 'verified' && bootstrap.peerOnline === true ? (
        <div className="mt-3 rounded-xl border border-border p-3">
          <p className="flex items-center gap-2 text-sm font-bold"><Loader2 size={16} className="animate-spin" aria-hidden="true" />جارٍ استعادة جلسة الحساب تلقائيًا…</p>
          <p className="mt-1 text-xs leading-6 text-muted">الهاتف متصل والمزامنة موثقة؛ لا حاجة إلى إعادة ربط الحساب.</p>
        </div>
      ) : status.data?.signedIn === false ? (
        <div className="mt-3 rounded-xl border border-warning/50 p-3">
          <p className="text-sm font-bold text-warning">انتهت جلسة حساب Google — المزامنة متوقفة</p>
          <p className="mt-1 text-xs leading-6 text-muted">لن يُرسل أو يصل أي تغيير، ولن يظهر كود ربط، حتى تعيد ربط الحساب. بيانات المحل كما هي، وستستكمل المزامنة من حيث توقفت.</p>
          <Button size="sm" className="mt-2" disabled={relinkBusy} onClick={() => void relink()}>{relinkBusy ? 'جارٍ إعادة الربط…' : 'إعادة ربط حساب Google'}</Button>
        </div>
      ) : null}
      {boot && bootstrap ? (
        <div className={`mt-3 rounded-xl border p-3 ${boot.tone === 'warn' ? 'border-warning/50' : 'border-border'}`}>
          <p className={`text-sm font-bold ${boot.tone === 'warn' ? 'text-warning' : ''}`}>{boot.title}</p>
          <p className="mt-1 text-xs leading-6 text-muted">{boot.text}</p>
          {peerPresenceLine(bootstrap) ? <p className={`mt-1 text-xs leading-6 ${bootstrap.peerOnline === false ? 'text-warning' : 'text-muted'}`}>{peerPresenceLine(bootstrap)}</p> : null}
          {bootstrap.reconciling && bootstrap.state === 'verified' ? (
            <p className="mt-3 flex items-center gap-2 text-xs font-bold">
              <Loader2 size={14} className="animate-spin" aria-hidden="true" />جارٍ مطابقة البيانات…
            </p>
          ) : null}
          {status.data?.signedIn !== false && ['pairing', 'bootstrapping', 'verifying'].includes(bootstrap.state) ? (
            <div className="mt-3">
              <p className="flex items-center gap-2 text-xs font-bold">
                {bootstrap.transferPaused
                  ? <span className="inline-block h-3.5 w-3.5 rounded-full border border-border" aria-hidden="true" />
                  : <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
                {bootstrap.transferPaused
                  ? `النقل في الانتظار حتى يفتح الهاتف${bootstrap.chunksTotal > 0 ? ` — اكتمل ${Math.min(100, Math.round((bootstrap.chunksDone / bootstrap.chunksTotal) * 100))}%` : ''}`
                  : bootstrap.state === 'pairing'
                    ? 'بانتظار إدخال الكود على الهاتف…'
                    : bootstrap.reconciling || bootstrap.detail === 'owing-reconcile'
                      ? 'جارٍ مطابقة البيانات…'
                      : bootstrap.state === 'verifying'
                        ? 'جارٍ التحقق مما وصل إلى الهاتف سجلًا بسجل…'
                        : bootstrap.chunksTotal > 0
                        ? `جارٍ الإرسال إلى الهاتف… ${Math.min(100, Math.round((bootstrap.chunksDone / bootstrap.chunksTotal) * 100))}%`
                        : 'جارٍ تجهيز بيانات المحل للإرسال…'}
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
                      {sec.state === 'done' ? '✓ ' : sec.state === 'current' && !bootstrap.transferPaused ? '⏳ ' : '• '}
                      {sec.label}
                      {sec.state === 'done' ? ' — اكتمل' : sec.state === 'current' && !bootstrap.transferPaused ? ' — جارٍ الآن' : ' — بانتظار دوره'}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          {signedIn && pairingCode && !codeExpired ? (
            <div className="mt-3 text-center">
              <p className="text-xs text-muted">أدخل هذا الكود على الهاتف الجديد:</p>
              <p dir="ltr" className="mt-1 text-4xl font-bold tracking-[0.35em]">{pairingCode}</p>
              {expiryLine ? <p className="mt-1 text-xs text-muted">{expiryLine}</p> : null}
            </div>
          ) : null}
          {pairingCode && codeExpired && expiryLine ? <p className="mt-2 text-xs leading-6 text-warning">{expiryLine}</p> : null}

          {canPair ? (
            pairingConfirm ? (
              <div className="mt-3">
                <p className="text-xs leading-6 text-warning">بمجرد ظهور الكود ينقطع أي هاتف مربوط سابقًا عن الإرسال والاستقبال. اعرض الكود فقط إذا كان الهاتف الجديد بحوزتك.</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" disabled={linkBusy === 'pairing'} onClick={() => void startPairing()}>{linkBusy === 'pairing' ? 'جارٍ عرض الكود…' : 'نعم، اعرض كود ربط هاتف جديد'}</Button>
                  <Button size="sm" variant="ghost" disabled={linkBusy === 'pairing'} onClick={() => setPairingConfirm(false)}>إلغاء</Button>
                </div>
              </div>
            ) : (
              <div className="mt-3">
                <Button size="sm" variant="outline" disabled={linkBusy === 'pairing'} onClick={() => setPairingConfirm(true)}>
                  {linkBusy === 'pairing' ? <><Loader2 size={14} className="animate-spin" aria-hidden="true" />جارٍ عرض الكود…</>
                    : pairingCode && !codeExpired ? 'عرض كود جديد بدلًا من هذا' : 'ربط هاتف جديد'}
                </Button>
              </div>
            )
          ) : (
            <div className="mt-3">
              <Button size="sm" variant="outline" disabled>ربط هاتف جديد</Button>
              <p className="mt-1 text-[11px] leading-6 text-muted">
                {!signedIn
                  ? 'الربط مقفل حتى تعيد ربط حساب Google أعلاه، حتى لا يظهر كود لا يمكن اعتماده.'
                  : bootstrap.state === 'fenced'
                    ? 'الربط مقفل هنا لأن المحل مربوط بحاسوب آخر. استعد الربط بالكود أدناه أولًا.'
                    : 'الربط مقفل حتى يكتمل نقل الهاتف الحالي ويتم التحقق منه، حتى لا ينقطع النقل في المنتصف.'}
              </p>
            </div>
          )}

          {bootstrap.state === 'fenced' ? (
            <div className="mt-3">
              <label htmlFor="sync-recovery-code" className="text-xs font-bold">كود الاسترجاع المحفوظ خارج الجهاز</label>
              <div className="mt-1 flex flex-wrap gap-2">
                <Input
                  id="sync-recovery-code" dir="ltr" autoComplete="off" className="max-w-64 text-center tracking-widest"
                  placeholder="XXXX-XXXX-XXXX-XXXX" value={recoveryInput} maxLength={64}
                  onChange={(e) => setRecoveryInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') void recover(); }}
                />
                <Button size="sm" disabled={linkBusy === 'recovery' || recoveryInput.trim().length < 8} onClick={() => void recover()}>
                  {linkBusy === 'recovery' ? 'جارٍ الاسترجاع…' : 'استعادة الربط هنا'}
                </Button>
              </div>
              <p className="mt-1 text-[11px] leading-6 text-muted">بعد الاسترجاع ينقطع الحاسوب والهاتف السابقان، وتربط الهاتف من جديد بكود ربط. لن تتغير بيانات المحل الموجودة هنا.</p>
            </div>
          ) : null}
        </div>
      ) : null}

      {bootstrap?.recoveryCodeOnce ? (
        <div className="mt-3 rounded-xl border border-warning/50 p-3">
          <p className="text-sm font-bold text-warning">اكتب كود الاسترجاع هذا خارج الحاسوب</p>
          <p dir="ltr" className="mt-2 text-center text-2xl font-bold tracking-[0.2em]">{bootstrap.recoveryCodeOnce}</p>
          <p className="mt-2 text-xs leading-6 text-muted">
            بهذا الكود تستعيد الربط إذا أُعيدت تهيئة الحاسوب أو استُبدل. اكتبه على ورقة واحفظها في مكان آمن؛ لن يظهر مرة أخرى بعد تأكيد كتابته، ولا يمكن استرجاعه إذا فُقد.
          </p>
          <div className="mt-3">
            <Button size="sm" disabled={linkBusy === 'saved'} onClick={() => void confirmSaved()}>
              {linkBusy === 'saved' ? 'جارٍ التأكيد…' : 'كتبته وحفظته'}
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
            {compare.isError ? <p className="text-warning">تعذّرت قراءة أرقام الجهاز. حاول مرة أخرى بعد قليل.</p> : null}
            {compare.data && (
              <>
                <p className="text-muted">أرقام هذا الجهاز فقط. افتح الشاشة نفسها على الهاتف وقارن سطرًا بسطر.</p>
                <table className="mt-2 w-full text-start">
                  <tbody>
                    {[['الأرباح', compare.data.money.profit], ['الدرج', compare.data.money.drawer], ['قيمة المخزون', compare.data.money.stockValue], ['المتبقي عند العملاء', compare.data.money.customerRemaining], ['مستحقات الموردين', compare.data.money.supplierDue]].map(([label, value]) => (
                      <tr key={String(label)}><td className="py-0.5 text-muted">{label}</td><td className="py-0.5 font-semibold">{formatEgp(Number(value))}</td></tr>
                    ))}
                  </tbody>
                </table>
                <table className="mt-3 w-full text-start">
                  <thead><tr className="text-muted"><th className="py-0.5">القسم</th><th className="py-0.5">السجلات</th><th className="py-0.5">المكرر</th></tr></thead>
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
                {(compare.data.owing ?? []).length ? (
                  <table className="mt-3 w-full text-start">
                    <thead><tr className="text-muted"><th className="py-0.5">عميل عليه مبلغ</th><th className="py-0.5">الأجهزة</th><th className="py-0.5">المتبقي</th></tr></thead>
                    <tbody>
                      {(compare.data.owing ?? []).map((o) => (
                        <tr key={o.uid ?? o.name}><td className="py-0.5">{o.name}</td><td className="py-0.5">{o.repairs}</td><td className="py-0.5 font-semibold">{formatEgp(o.owed)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                ) : null}
                <p className="mt-2 text-muted">إذا اختلفت قائمة العملاء المدينين بين الجهازين، تُصحح تلقائيًا من الكمبيوتر عند استقرار المزامنة.</p>
                <p className="mt-2 text-muted">المكرر هو سجلات تكرر المعلومة نفسها. إذا لم يكن هذا الرقم صفرًا على جهاز، فالمشكلة ليست سجلًا ناقصًا.</p>
              </>
            )}
          </div>
        )}
      </div>
      {syncLine ? <p className={`mt-2 text-xs leading-6 ${syncLine.tone === 'warn' ? 'text-warning' : 'text-muted'}`}>{syncLine.text}</p> : null}

      {q.isError ? <p className="mt-3 text-sm text-muted">تعذّرت قراءة قائمة الأسئلة. أعد فتح الإعدادات أو حاول لاحقًا.</p> : null}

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
                      توجد دفعة أخرى بالمبلغ نفسه على الجهاز نفسه: {d.aAt ? formatDateTime(d.aAt) : ''} و{d.bAt ? formatDateTime(d.bAt) : ''}. كلتاهما محسوبة كما هي؛ إذا كانتا دفعة واحدة فيمكن حذف إحداهما من الجهاز.
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" disabled={busy === d.id} onClick={() => void dismiss(d.id)}>دفعتان منفصلتان</Button>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="mt-1 text-xs leading-6 text-muted">
                      تبيّن أن هذه الدفعة تطابق دفعة أخرى بالمبلغ والوقت نفسيهما، فحُسبت مرة واحدة. إذا كانت دفعة حقيقية منفصلة، سجّلها من جديد.
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" disabled={busy === d.id} onClick={() => void restore(d.id)}>كانت دفعة منفصلة</Button>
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
          <h3 className="flex items-center gap-2 text-sm font-bold"><TriangleAlert size={16} aria-hidden="true" />حذف من الهاتف</h3>
          <ul className="mt-2 space-y-3">
            {(notices.data ?? []).map((n) => (
              <li key={`n${n.id}`} className="rounded-xl border border-border p-3">
                <p className="text-sm font-bold">{TABLE_LABEL[n.tbl] ?? 'بيانات'}{n.label ? `: ${n.label}` : ''}</p>
                <p className="mt-1 text-xs leading-6 text-muted">حذف الهاتف هذا السجل. ما يزال موجودًا هنا كما هو، والقرار لك.</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" disabled={busy === n.id} onClick={() => void answerNotice(n.id, 'deleted-here')}>احذفه من هنا أيضًا</Button>
                  <Button size="sm" variant="outline" disabled={busy === n.id} onClick={() => void answerNotice(n.id, 'kept')}>إبقاؤه</Button>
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
              {(status.data?.waiting ?? 0) === 1 ? 'توجد حركة بانتظار وصول السجل المرتبط بها' : `توجد ${status.data?.waiting} حركات بانتظار وصول السجلات المرتبطة بها`}، وستُطبق تلقائيًا دون إجراء منك.
            </p>
          ) : null}
          {(status.data?.conflicts ?? 0) > open.length ? (
            <p className="mt-1 text-[11px] leading-6 text-muted">
              وتوجد {(status.data?.conflicts ?? 0) - open.length} عناصر أخرى؛ يُعرض الأحدث فقط، وجميعها محفوظة ويمكن الإجابة عنها تباعًا.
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
                  <Button size="sm" variant="outline" disabled={busy === c.id} onClick={() => void answer(c, 'remote')}>إعادة المحاولة</Button>
                </div>
                <div className="mt-1">
                  <Button size="sm" variant="ghost" disabled={busy === c.id} onClick={() => setLater((x) => [...x, c.id])}>لاحقًا</Button>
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
                        <span className="text-muted">على الحاسوب:</span> {shownValue(f.column, f.local)}
                        <br />
                        <span className="text-muted">على الهاتف:</span> {shownValue(f.column, f.remote)}
                      </dd>
                    </div>
                  ))}
                </dl>
                {/* the two real choices stay together; «بعدين» is always last and on its own */}
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" disabled={busy === c.id} onClick={() => void answer(c, 'local')}>الاحتفاظ بقيمة الحاسوب</Button>
                  <Button size="sm" variant="outline" disabled={busy === c.id} onClick={() => void answer(c, 'remote')}>اعتماد قيمة الهاتف</Button>
                </div>
                <div className="mt-1">
                  <Button size="sm" variant="ghost" disabled={busy === c.id} onClick={() => setLater((x) => [...x, c.id])}>لاحقًا</Button>
                </div>
              </li>
            )))}
          </ul>
        </div>
      ) : null}

      {(reports.data ?? []).length ? (
        <div className="mt-4">
          <h3 className="flex items-center gap-2 text-sm font-bold"><TriangleAlert size={16} aria-hidden="true" />حركات لم تُطبق</h3>
          <ul className="mt-2 space-y-1">
            {(reports.data ?? []).slice(0, 8).map((r) => (
              <li key={r.id} className="text-xs leading-6">
                <span className="block">{r.detail}</span>
                <span className="block text-[11px] text-muted">{formatDateTime(r.at)}</span>
              </li>
            ))}
          </ul>
          <div className="mt-3">
            <Button size="sm" variant="outline" disabled={linkBusy === 'reports'} onClick={() => void markReportsSeen()}>
              {linkBusy === 'reports' ? 'جارٍ التعليم…' : 'تعليم الكل كمقروء'}
            </Button>
          </div>
        </div>
      ) : null}

      {(review.data ?? []).length ? (
        <div className="mt-4">
          <h3 className="flex items-center gap-2 text-sm font-bold"><History size={16} aria-hidden="true" />سجل القيم غير المطبقة{(reviewCount ?? 0) > 0 ? ` (${reviewCount})` : ''}</h3>
          <p className="mt-1 text-xs leading-6 text-muted">عند تغيير الحقل نفسه على الجهازين تبقى القيمة التي وصلت أولًا، وتُحفظ الأخرى هنا للاطلاع. لا يلزم أي رد منك.</p>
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
          {(review.data ?? []).length > 20 ? <p className="mt-2 text-[11px] text-muted">يُعرض أحدث 20 عنصرًا غير مقروء فقط.</p> : null}
          <div className="mt-3">
            <Button size="sm" variant="outline" disabled={linkBusy === 'review'} onClick={() => void markReviewSeen()}>
              {linkBusy === 'review' ? 'جارٍ التعليم…' : 'تعليم الكل كمقروء'}
            </Button>
          </div>
        </div>
      ) : null}
      {review.isError && (reviewCount ?? 0) > 0 ? <p className="mt-3 text-sm text-muted">توجد {(reviewCount ?? 0)} عناصر في سجل القيم غير المطبقة، لكن تعذّرت قراءتها الآن.</p> : null}

      <DuplicateNotice />

      {(recent.data ?? []).length ? (
        <div className="mt-4">
          <h3 className="flex items-center gap-2 text-sm font-bold"><History size={16} aria-hidden="true" />أحدث التغييرات بين الجهازين</h3>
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
