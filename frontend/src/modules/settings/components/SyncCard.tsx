import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CloudDownload, Loader2, TriangleAlert } from 'lucide-react';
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
import { bootstrapLine, changed, columnLabel, lastRunLine, pairingExpiryLine, peerPresenceLine, rejectedLine, subject, shownValue, TABLE_LABEL } from '../lib/syncLabels';
import { DuplicateNotice } from '@/modules/sync/components/DuplicateBanner';
import { LockedFeature } from '@/modules/license/components/FeatureLocked';
import { useFeature } from '@/modules/license/hooks/useLicense';

const key = ['sync', 'conflicts'] as const;

/**
 * The exchange with the phone, and the three things that need him: two devices changed the same thing, the phone
 * deleted something, or a payment was recognised as a repeat of one already counted. Nothing is overwritten or thrown
 * away behind his back; every one of them is a question with an answer.
 */
/** The table names in the words he uses, so a pending row reads as «حركة أرباح» and not «profit_transactions». */
const PENDING_TABLE_AR: Record<string, string> = {
  capital_transactions: 'حركة الخزنة', profit_transactions: 'حركة أرباح', repair_payments: 'دفعة على جهاز',
  stock_movements: 'حركة مخزون', items: 'صنف', suppliers: 'مورد', supplier_purchases: 'فاتورة مورد',
  supplier_returns: 'مرتجع مورد', supplier_payments: 'دفعة لمورد', supplier_payment_allocations: 'توزيع دفعة',
  repairs: 'جهاز', repair_items: 'قطعة في جهاز', customers: 'عميل', categories: 'تصنيف',
  device_models: 'موديل', technicians: 'فني', shop_profile: 'بيانات المحل',
};

export function SyncCard() {
  const qc = useQueryClient();
  const syncAllowed = useFeature('sync');
  const q = useQuery({ queryKey: key, queryFn: syncApi.conflicts, enabled: syncAllowed === true });
  // Fast only while something is actually moving (pairing/transfer); idle polling every 5s
  // re-rendered the whole card and kept the backend busy for nothing.
  const status = useQuery({
    queryKey: ['sync', 'status'] as const, queryFn: syncApi.status, enabled: syncAllowed === true,
    refetchInterval: (query) => (query.state.data?.bootstrap?.reconciling || ['pairing', 'bootstrapping', 'verifying'].includes(query.state.data?.bootstrap?.state ?? '') ? 2_000 : 15_000),
  });
  const notices = useQuery({ queryKey: ['sync', 'notices'] as const, queryFn: syncApi.notices, enabled: syncAllowed === true });
  const dropped = useQuery({ queryKey: ['sync', 'dropped'] as const, queryFn: syncApi.dropped, enabled: syncAllowed === true });
  const reports = useQuery({ queryKey: ['sync', 'reports'] as const, queryFn: syncApi.reports, enabled: syncAllowed === true });
  const [later, setLater] = useState<number[]>([]);
  const [busy, setBusy] = useState<number | null>(null);
  // linking a phone / recovering this computer / the review log: each action waits for the answer before it says anything
  const [linkBusy, setLinkBusy] = useState<'pairing' | 'recovery' | 'saved' | 'reports' | null>(null);
  const [retrying, setRetrying] = useState(false);
  const retryNow = async (): Promise<void> => {
    setRetrying(true);
    try { await syncApi.runNow(); await qc.invalidateQueries({ queryKey: ['sync'] }); toast.success('جرّبت المزامنة تاني'); }
    catch (e) { toast.error(userErrorText(e, 'تعذّر تشغيل المزامنة. جرّب تاني بعد لحظة.')); }
    finally { setRetrying(false); }
  };
  const [pairingConfirm, setPairingConfirm] = useState(false);
  const [recoveryInput, setRecoveryInput] = useState('');
  const bootstrap = status.data?.bootstrap ?? null;
  const boot = bootstrapLine(bootstrap);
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
  // Anything that changed the data on this device: a local exchange, or a document the feed applied. `delivered` moves
  // on every applied change, which is what an open screen needs to hear about — before this, an update that did not
  // change any count left the screen showing the old value until he refreshed it himself.
  const statusMark = status.data
    ? `${status.data.conflicts}|${status.data.notices}|${status.data.dropped}|${status.data.last?.at ?? ''}|${status.data.listener?.delivered ?? 0}|${status.data.listener?.lastAt ?? ''}`
    : '';
  const seenMark = useRef('');
  useEffect(() => {
    if (!statusMark) return;
    if (seenMark.current && seenMark.current !== statusMark) {
      // Everything, not only the sync lists: the change that arrived belongs to whatever screen he has open.
      void qc.invalidateQueries();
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
  /** Automatic sync in one line: whether it is running, and if not, why and what to do. */
  const lh = status.data?.listener;
  const why = status.data?.listenerWhy;
  const syncLine = ((): { text: string; tone: 'ok' | 'warn' } | null => {
    // The engine runs on its own thread; when it has not answered in time the program is fine and the truth on this
    // card is the last one it had. Saying so is the difference between «معلّق» and «متأخر».
    if (status.data?.workerStalled) return { text: 'المزامنة متأخرة قليلًا؛ البرنامج يعمل بشكل طبيعي والبيانات تُحفظ على هذا الحاسوب.', tone: 'warn' };
    // Neither host could start this session: sync is off, nothing is lost (the journal keeps every change and the next
    // launch sends it), and the card says exactly that instead of leaving him to guess.
    if (status.data?.engineMode === 'off') return { text: 'المزامنة متوقفة في هذه الجلسة؛ كل تعديل محفوظ على هذا الحاسوب وسيُرسل عند إعادة تشغيل البرنامج.', tone: 'warn' };
    if (lh?.state === 'live') return { text: 'المزامنة تعمل.', tone: 'ok' };
    if (lh?.state === 'attaching') return { text: 'جارٍ الاتصال بالمزامنة…', tone: 'ok' };
    if (lh?.state === 'error') {
      // Linked + verified: a transient refresh failure retries silently in the
      // background; never contradict «الحساب مربوط» with a re-link warning.
      // Listener down != exchange failed: the 5s exchange may still run, so say exactly that.
      return { text: 'الاتصال المباشر متوقف مؤقتًا، وستستمر المحاولة تلقائيًا.', tone: 'warn' };
    }
    if (why === 'no-session') {
      if (status.data?.grantLinked && !status.data?.needsReauth) return { text: 'جارٍ استعادة جلسة الحساب تلقائيًا…', tone: 'ok' };
      if (bootstrap?.peerOnline === true || bootstrap?.reconciling) return { text: 'جارٍ استعادة جلسة الحساب…', tone: 'ok' };
      return { text: 'الحساب غير مرتبط.', tone: 'warn' };
    }
    if (why === 'no-config') return { text: 'المزامنة غير مهيأة في هذه النسخة.', tone: 'warn' };
    if (why === 'sdk') return { text: userErrorText(status.data?.listenerError ?? '', 'تعذّر الاتصال بالمزامنة.'), tone: 'warn' };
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

  if (syncAllowed === false) {
    return (
      <LockedFeature feature="sync">
        <Card className="p-4" aria-hidden="true">
          <h2 className="flex items-center gap-2 text-lg font-bold"><CloudDownload size={18} aria-hidden="true" />المزامنة مع الهاتف</h2>
          <div className="mt-3 space-y-3 rounded-xl border border-border p-3">
            <div className="h-4 w-2/3 rounded bg-background" />
            <div className="h-4 w-1/2 rounded bg-background" />
            <div className="h-9 w-36 rounded-lg bg-background" />
          </div>
        </Card>
      </LockedFeature>
    );
  }
  return (
    <Card id="sync-issues" className="p-4">
      <h2 className="flex items-center gap-2 text-lg font-bold"><CloudDownload size={18} aria-hidden="true" />المزامنة مع الهاتف</h2>

      {/* Where linking stands, and the one action that belongs to it: a pairing code, or recovery when this
          computer is not the authorised one. The one-time recovery code sits above everything until he confirms
          he wrote it down — it is the only way back after a format. */}
      {status.data?.signedIn === false && status.data.sessionActionNeeded === false ? (
        <div className="mt-3 rounded-xl border border-border p-3">
          <p className="flex items-center gap-2 text-sm font-bold"><Loader2 size={16} className="animate-spin" aria-hidden="true" />جارٍ استعادة جلسة الحساب تلقائيًا…</p>
                  </div>
      ) : status.data?.sessionActionNeeded ? (
        <div className="mt-3 rounded-xl border border-warning/50 p-3">
          <p className="text-sm font-bold text-warning">انتهت جلسة حساب Google — المزامنة متوقفة</p>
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
                {bootstrap.transferPaused || bootstrap.stalled
                  ? <span className="inline-block h-3.5 w-3.5 rounded-full border border-border" aria-hidden="true" />
                  : <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
                {bootstrap.transferPaused
                  ? 'الهاتف غير متصل'
                  : bootstrap.stalled
                    ? 'توقّف الإرسال — الهاتف لم يتابع، ويُستأنف عند أول اتصال'
                    : bootstrap.state === 'pairing'
                    ? 'بانتظار إدخال الكود على الهاتف…'
                    : bootstrap.reconciling || bootstrap.detail === 'owing-reconcile'
                      ? 'جارٍ المزامنة…'
                      : bootstrap.state === 'verifying'
                        ? 'جارٍ التحقق…'
                        : bootstrap.chunksTotal > 0
                        ? `جارٍ الإرسال إلى الهاتف… ${Math.min(100, Math.round((bootstrap.chunksDone / bootstrap.chunksTotal) * 100))}%`
                        : 'جارٍ الإرسال إلى الهاتف…'}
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
              <p className="text-xs text-muted">كود الربط</p>
              <p dir="ltr" className="mt-1 text-4xl font-bold tracking-[0.35em]">{pairingCode}</p>
              {expiryLine ? <p className="mt-1 text-xs text-muted">{expiryLine}</p> : null}
            </div>
          ) : null}
          {pairingCode && codeExpired && expiryLine ? <p className="mt-2 text-xs leading-6 text-warning">{expiryLine}</p> : null}

          {canPair ? (
            pairingConfirm ? (
              <div className="mt-3">
                <p className="text-xs leading-6 text-warning">سيتوقف الهاتف المربوط سابقًا عن المزامنة.</p>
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
            </div>
          ) : null}
        </div>
      ) : null}

      {bootstrap?.recoveryCodeOnce ? (
        <div className="mt-3 rounded-xl border border-warning/50 p-3">
          <p className="text-sm font-bold text-warning">اكتب كود الاسترجاع هذا خارج الحاسوب</p>
          <p dir="ltr" className="mt-2 text-center text-2xl font-bold tracking-[0.2em]">{bootstrap.recoveryCodeOnce}</p>
<p className="mt-2 text-xs leading-6 text-muted">احفظه خارج الحاسوب. لن يظهر مرة أخرى.</p>
          <div className="mt-3">
            <Button size="sm" disabled={linkBusy === 'saved'} onClick={() => void confirmSaved()}>
              {linkBusy === 'saved' ? 'جارٍ التأكيد…' : 'كتبته وحفظته'}
            </Button>
          </div>
        </div>
      ) : null}

      {line ? <p className={`mt-2 text-xs leading-6 ${line.tone === 'warning' ? 'text-warning' : 'text-muted'}`}>{line.text}</p> : null}

      {syncLine ? <p className={`mt-2 text-xs leading-6 ${syncLine.tone === 'warn' ? 'text-warning' : 'text-muted'}`}>{syncLine.text}</p> : null}
      {/* The rows the other device has not confirmed, named. A count alone left him and me guessing for two hours about
          five rows nothing on any screen could identify. */}
      {(status.data?.pendingRows?.length ?? 0) > 0 ? (
        <div className="mt-2 rounded-lg border border-warning/40 bg-warning-soft/40 p-2 text-[11px] leading-6">
          <p className="font-bold">صفوف لسه مستنية تأكيد من الجهاز التاني ({status.data?.pendingRows?.length}):</p>
          <ul className="mt-1 space-y-0.5">
            {(status.data?.pendingRows ?? []).map((r) => (
              <li key={`${r.tbl}:${r.seq}`}>
                {PENDING_TABLE_AR[r.tbl] ?? r.tbl}
                {r.label ? ` — ${r.label}` : ''}
                {r.sentAt ? ' — اتبعت' : ' — لسه ما اتبعتش'}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {/* No status at all is not "idle": the engine could not be reached on this computer. Saying nothing here would leave
          him believing sync is fine while nothing is leaving the shop. */}
      {status.isError && !status.data ? <p role="alert" className="mt-2 text-xs leading-6 text-danger">تعذّرت قراءة حالة المزامنة. البرنامج يعمل والبيانات تُحفظ على هذا الحاسوب؛ أعد تشغيل البرنامج، وإن تكرر أرسل ملف السجل.</p> : null}

      {q.isError ? <p className="mt-3 text-sm text-muted">تعذّرت قراءة قائمة الأسئلة. أعد فتح الإعدادات أو حاول لاحقًا.</p> : null}

      {/* Rows that have not landed yet. Money no longer waits behind a question, so this is the one case left: the
          record a row points at has not arrived. It was invisible before, which is how a payment could sit on one
          device and never show on the other without a word on screen. */}
      {/* A failed exchange used to live only in the diagnostics export: the request answered ok, so nothing on
          screen said a round had failed. He should read it here, in one sentence, with the action next to it. */}
      {status.data?.problem ? (
        <div className="mt-4 rounded-xl border border-danger/40 bg-danger/5 p-3">
          <h3 className="flex items-center gap-2 text-sm font-bold text-danger">
            <TriangleAlert size={16} aria-hidden="true" />آخر محاولة مزامنة مافيش عليها اتفاق
          </h3>
          <p className="mt-1 text-xs leading-6">{status.data.problem.message}</p>
          {status.data.problem.detail ? <p className="mt-1 text-[11px] leading-5 text-muted" dir="ltr">{status.data.problem.detail}</p> : null}
          <p className="mt-1 text-xs leading-6 text-muted">
            الأسطر محفوظة على الجهاز زي ما هي، وهتتبعت لوحدها أول ما المزامنة ترجع. آخر محاولة {formatDateTime(status.data.problem.at)}.
          </p>
          <Button size="sm" variant="outline" className="mt-2" disabled={retrying} onClick={() => void retryNow()}>حاول تاني</Button>
        </div>
      ) : null}

      {/* The automatic pass repairs by itself; the only thing worth a line is what it gave up on after its attempts. */}
      {(status.data?.reconcileUnresolved ?? []).length ? (
        <div className="mt-4 rounded-xl border border-warning/40 bg-warning-soft/40 p-3">
          <h3 className="text-sm font-bold">سطور لسه مش متطابقة بين الجهازين</h3>
          <ul className="mt-1 space-y-1 text-xs leading-6 text-muted">
            {(status.data?.reconcileUnresolved ?? []).map((u) => (
              <li key={u.tbl}>{u.tbl === 'capital_transactions' ? 'حركات الدرج' : u.tbl === 'profit_transactions' ? 'حركات الأرباح' : u.tbl === 'repair_payments' ? 'مدفوعات الإصلاح' : 'حركات المخزون'}: {u.count}</li>
            ))}
          </ul>
          <p className="mt-1 text-xs leading-6 text-muted">المزامنة بتحاول لوحدها كل شوية. لو الرقم فضل ثابت، ابعت تشخيص المزامنة للدعم.</p>
        </div>
      ) : null}

      {(status.data?.waiting ?? 0) > 0 ? (
        <div className="mt-4 rounded-xl border border-border p-3">
          <h3 className="flex items-center gap-2 text-sm font-bold">
            {status.data?.waiting === 1 ? 'سطر واحد في الانتظار' : status.data?.waiting === 2 ? 'سطران في الانتظار' : `${status.data?.waiting ?? 0} أسطر في الانتظار`}
          </h3>
          <p className="mt-1 text-xs leading-6 text-muted">لم يصل السجل الذي تشير إليه بعد. تُطبَّق تلقائيًا عند وصوله، ولا تحتاج منك شيئًا.</p>
        </div>
      ) : null}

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
                      {d.aAt ? formatDateTime(d.aAt) : ''} — {d.bAt ? formatDateTime(d.bAt) : ''}
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" disabled={busy === d.id} onClick={() => void dismiss(d.id)}>دفعتان منفصلتان</Button>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="mt-1 text-xs leading-6 text-muted">
                      حُسبت مرة واحدة.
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
                <p className="mt-1 text-xs leading-6 text-muted">حُذف من الهاتف.</p>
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
            {(reports.data ?? []).slice(0, 5).map((r) => (
              <li key={r.id} className="text-xs leading-6">
                <span className="block">{r.detail}</span>
                <span className="block text-[11px] text-muted">{formatDateTime(r.at)}</span>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={linkBusy === 'reports'} onClick={() => void markReportsSeen()}>
              {linkBusy === 'reports' ? 'جارٍ التعليم…' : 'تعليم الكل كمقروء'}
            </Button>
          </div>
        </div>
      ) : null}


      <DuplicateNotice />

    </Card>
  );
}
