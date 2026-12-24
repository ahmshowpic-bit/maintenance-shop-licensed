import { useQuery, useQueryClient } from '@tanstack/react-query';
import { APP_SCHEMA_MAX, type AndroidBackupInfo, type CloudBackupStatus } from '@shared/types/settings';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { driveBackupsApi } from '@/api/androidBackup';
import { settingsApi } from '@/api/settings';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DialogShell } from '@/components/ui/dialog';
import { formatDateTime } from '@/lib/dates';
import { userErrorText } from '@/lib/userError';
import { formatBytes } from '../lib/backupForm';
import { cloudProgressView, forwardOnly, refreshProgressView } from '../lib/cloudProgress';
import { cleanPinDigit, pinBoxes, pinComplete, PIN_BOXES } from '../lib/pinInput';
import { useSettingsWrite } from '../hooks/useSettings';
import { useFeature } from '@/modules/license/hooks/useLicense';
import { driveGrantState } from '../lib/sessionState';
import { FeatureLocked } from '@/modules/license/components/FeatureLocked';

const KEY = ['settings', 'cloud-backup'] as const;
const LISTS_KEY = ['settings', 'cloud-backup', 'backups'] as const;
type Kind = 'windows' | 'android';

/** Automatic backup to the owner's Google Drive (hidden app folder). The real reason of a failure is shown here and in a toast. */
export function CloudBackupCard() {
  const qc = useQueryClient();
  const fetchingList = useRef(false);                                          // the status is polled faster while the Android list refreshes
  const q = useQuery({ queryKey: KEY, queryFn: settingsApi.cloudStatus, refetchInterval: (query) => (query.state.data?.state === 'connecting' ? 2000 : query.state.data?.busy || fetchingList.current ? (fetchingList.current ? 400 : 1000) : 30_000) });
  const [code, setCode] = useState('');
  const refresh = () => { void qc.invalidateQueries({ queryKey: KEY }); };
  const connect = useSettingsWrite((c: string) => settingsApi.cloudConnect(c), () => { toast.info('أكمل الموافقة في المتصفح.'); refresh(); });
  const setPassword = useSettingsWrite((c: string) => settingsApi.cloudSetPassword(c), () => { toast.success('تم حفظ رمز النسخة، وبدأ رفع أول نسخة إلى Google Drive.'); setCode(''); refresh(); });
  // A finished copy changes what Drive holds, so the list is refetched once, right after it — not on every visit.
  const run = useSettingsWrite(() => settingsApi.cloudRun(), () => { toast.success('تم رفع نسخة إلى Google Drive.'); refresh(); void qc.invalidateQueries({ queryKey: LISTS_KEY }); });
  const off = useSettingsWrite(() => settingsApi.cloudDisconnect(), () => { toast.success('تم فصل الحساب.'); refresh(); });

  const backupAllowed = useFeature('backup');
  const renewalBeatsFlag = !!q.data?.tokenRenewedAt && (!q.data?.needsReauthAt || q.data.tokenRenewedAt >= q.data.needsReauthAt);
  const s = q.data;
  // Drive truth only: working sync never converts a dead Drive grant to
  // «متصل». Connected requires a Drive token renewal after the flag.
  const state = driveGrantState({ state: s?.state, grantLinked: s?.state === 'connected' || s?.state === 'needs_reauth', needsReauth: s?.state === 'needs_reauth', needsReauthAt: s?.needsReauthAt, tokenRenewedAt: s?.tokenRenewedAt });
  const linked = state === 'connected' || state === 'needs_reauth';
  // Linked through «اربط حساب Google» but the 4-digit backup code was never chosen: no backup can run yet, so the card
  // asks for the code here instead of showing «متصل» with an «انسخ الآن» button that only fails.
  const needsCode = state === 'connected' && s?.hasBackupPassword === false;
  const cleanCode = (v: string) => v.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/\D/g, '').slice(0, 4);
  // the phone's backups live in the same hidden folder: listed only while the account is linked
  // Opening Settings must not cost three Google calls every time: the list is a snapshot, refreshed when he presses
  // «تحديث» or after a copy finishes, not on every visit. Thirty minutes keeps it honest without reaching the internet
  // each time the screen opens.
  const android = useQuery({ queryKey: LISTS_KEY, queryFn: driveBackupsApi.list, enabled: linked && backupAllowed !== false, staleTime: 30 * 60_000 });
  fetchingList.current = android.isFetching;
  // a new refresh must not start from the previous refresh's last number still sitting in the cached status
  const refreshStatus = () => { void qc.invalidateQueries({ queryKey: KEY, exact: true }); };   // exact: the Android list key starts with KEY and must not be refetched by this
  const manualRefresh = useRef(false);                                        // the bar belongs to the «تحديث» button, not to a normal load
  const startRefresh = () => {
    manualRefresh.current = true;
    qc.setQueryData<CloudBackupStatus>(KEY, (old) => (old && old.progress?.phase === 'listing' ? { ...old, progress: null } : old));
    void android.refetch(); refreshStatus();
  };
  const wasFetching = useRef(false);
  useEffect(() => { if (wasFetching.current && !android.isFetching) { manualRefresh.current = false; refreshStatus(); } wasFetching.current = android.isFetching; });
  const [restoring, setRestoring] = useState<{ kind: Kind; backup: AndroidBackupInfo } | null>(null);

  // A stored failure is shown once, in the inline banner below — not also as a toast on every visit to Settings.

  const shownPct = useRef(0);                                                  // highest percent drawn in the current operation
  const fwd = forwardOnly(shownPct.current, cloudProgressView(s?.progress?.phase === 'listing' ? null : s?.progress, !!s?.busy || run.isPending));
  shownPct.current = fwd.kept;
  const prog = fwd.view;
  const listPct = useRef(0);                                                   // same rule for the refresh bar: forward only, back to 0 for the next refresh
  // The refresh bar appears only for the owner's own «تحديث» press. Merely opening Settings loads the list (one Drive listing plus a
  // 64 KiB header per file); drawing a percentage for that made it look like a backup was running every time he opened Settings.
  const lf = forwardOnly(listPct.current, refreshProgressView(s?.progress, android.isFetching && manualRefresh.current));
  listPct.current = lf.kept;
  const listProg = lf.view;
  return (
    <Card className="space-y-2.5 p-4">
      <h2 className="text-lg font-bold">نسخ احتياطي تلقائي إلى Google Drive</h2>
      {backupAllowed === false && <FeatureLocked feature="backup" />}
      {q.isError ? <p role="alert" className="text-sm text-danger">{userErrorText(q.error, 'تعذّرت قراءة حالة النسخ الاحتياطي.')}</p> : null}
      <p className="text-sm">الحالة: {needsCode ? '✅ الحساب مربوط — يلزم اختيار رمز النسخة' : state === 'connected' ? '✅ متصل' : state === 'connecting' ? '⏳ جارٍ الربط… أكمل في المتصفح' : state === 'needs_reauth' ? '⚠️ يلزم إعادة الربط' : 'غير متصل'}</p>
      {linked && (
        <p className="text-sm text-muted">
          {s?.lastBackupAt ? `آخر نسخة: ${formatDateTime(s.lastBackupAt)}${s.lastBytes ? ` • ${formatBytes(s.lastBytes)}` : ''}${s.count || s.androidCount ? ` • ${(s.count ?? 0).toLocaleString('en-US')} للحاسوب / ${(s.androidCount ?? 0).toLocaleString('en-US')} للهاتف` : ''}` : 'لم تُرفع نسخة بعد'}
        </p>
      )}
      {linked && s?.backupCoordination ? <p className="text-sm text-muted">{s.backupCoordination.peerDoneAt && (!s.backupCoordination.ownDoneAt || s.backupCoordination.peerDoneAt > s.backupCoordination.ownDoneAt)
        ? `آخر نسخة: ${formatDateTime(s.backupCoordination.peerDoneAt)}.`
        : ''}</p> : null}
      {s?.lastError && !needsCode && !(renewalBeatsFlag && /تسجيل الدخول|ربط حساب|انتهت جلسة|إعادة الربط/.test(s.lastError.message)) ? <p role="alert" className="rounded-lg bg-warning-soft px-3 py-1.5 text-sm text-warning">⚠️ {userErrorText(s.lastError.message, 'تعذّر النسخ الاحتياطي إلى Google Drive.')}</p> : null}
      {/* A failure a retry cannot change stops the automatic copy (PERMANENT_FAILURES in the service). Saying so once is
          what keeps the app from repeating the same attempt every hour and saying nothing new. */}
      {s?.stopped && !needsCode ? <p role="status" className="rounded-lg bg-warning-soft px-3 py-1.5 text-sm text-warning">⏸️ النسخ التلقائي متوقف حتى تُحل المشكلة. بعد إصلاح السبب اضغط «انسخ الآن».</p> : null}
      {prog ? (
        <div role="progressbar" aria-label={prog.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={prog.percent ?? undefined} className="space-y-1">
          <div className="h-2 w-full overflow-hidden rounded-full bg-border">
            <div className="h-full rounded-full bg-primary transition-[width] duration-300 ease-out" style={{ width: `${prog.percent ?? 0}%` }} />
          </div>
          <p className="text-xs text-muted">{prog.label}</p>
        </div>
      ) : null}
      {needsCode ? (
        <div className="space-y-2 rounded-lg border border-dashed border-border p-3">
          <p className="text-sm leading-6">اختر رمز النسخة (4 أرقام).</p>
          <div className="flex flex-wrap items-center gap-2">
            <input type="password" inputMode="numeric" maxLength={4} value={code} onChange={(e) => setCode(cleanCode(e.target.value))} placeholder="رمز 4 أرقام" aria-label="رمز النسخة (4 أرقام)"
              className="h-9 w-32 rounded-lg border border-border bg-background px-2 text-center" />
            <Button size="sm" disabled={code.length !== 4 || setPassword.isPending || s?.busy} onClick={() => setPassword.mutate(code)}>{setPassword.isPending ? 'جارٍ الحفظ…' : 'حفظ الرمز وبدء النسخ'}</Button>
            <Button size="sm" variant="outline" disabled={off.isPending} onClick={() => off.mutate(undefined as never)}>فصل الحساب</Button>
          </div>
        </div>
      ) : state === 'connected' && (
        <div className="flex gap-2">
          <Button size="sm" disabled={run.isPending || s?.busy || backupAllowed === false} onClick={() => run.mutate(undefined as never)}>{run.isPending || s?.busy ? 'جارٍ النسخ…' : 'انسخ الآن'}</Button>
          <Button size="sm" variant="outline" disabled={off.isPending} onClick={() => off.mutate(undefined as never)}>فصل الحساب</Button>
        </div>
      )}
      {(state === 'disconnected' || state === 'needs_reauth') && (
        <div className="flex flex-wrap items-center gap-2">
          <input type="password" inputMode="numeric" maxLength={4} value={code} onChange={(e) => setCode(cleanCode(e.target.value))} placeholder="رمز 4 أرقام" aria-label="رمز النسخة (4 أرقام)"
            className="h-9 w-32 rounded-lg border border-border bg-background px-2 text-center" />
          <Button size="sm" disabled={code.length !== 4 || connect.isPending} onClick={() => connect.mutate(code)}>ربط حساب Google</Button>
          {state === 'needs_reauth' && <Button size="sm" variant="outline" disabled={off.isPending} onClick={() => off.mutate(undefined as never)}>فصل الحساب</Button>}
        </div>
      )}

      <div className="space-y-2 border-t border-border pt-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold">النسخ على Google Drive</h3>
          {linked && (
            <Button size="sm" variant="outline" disabled={android.isFetching} onClick={startRefresh}>
              {android.isFetching ? 'جارٍ التحديث…' : 'تحديث'}
            </Button>
          )}
        </div>
        {listProg ? (
          <div role="progressbar" aria-label={listProg.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={listProg.percent ?? 0} data-testid="android-refresh-bar" className="space-y-1">
            <div className="h-2 w-full overflow-hidden rounded-full bg-border">
              <div className="h-full rounded-full bg-primary transition-[width] duration-300 ease-out" style={{ width: `${listProg.percent ?? 0}%` }} />
            </div>
            <p className="text-xs text-muted">{listProg.label}</p>
          </div>
        ) : null}
        {!linked ? (
          // No status at all is not "not linked": a read that failed (or has not landed) must not accuse him of never
          // linking the account he linked. Say what actually happened.
          <p className="rounded-lg border border-dashed border-border p-3 text-center text-sm text-muted">
            {s ? 'اربط حساب Google أولًا لعرض النسخ.' : 'تعذّر قراءة حالة الحساب.'}
          </p>
        ) : android.isError ? (
          <p role="alert" className="text-sm text-danger">{userErrorText(android.error, 'تعذّرت قراءة النسخ على Google Drive.')}</p>
        ) : android.isPending ? (
          <p className="text-sm text-muted">جارٍ التحميل…</p>
        ) : (
          <>
            <BackupList kind="windows" title="نسخ الحاسوب (هذا الجهاز)" total={android.data!.windowsCount} items={android.data!.windows}
              empty="لا توجد نسخ للحاسوب على Google Drive" onRestore={(b) => setRestoring({ kind: 'windows', backup: b })} />
            <BackupList kind="android" title="نسخ الهاتف" total={android.data!.androidCount} items={android.data!.android}
              empty="لا توجد نسخ للهاتف على Google Drive" onRestore={(b) => setRestoring({ kind: 'android', backup: b })} />
          </>
        )}
      </div>
      {restoring && <DriveRestoreDialog kind={restoring.kind} backup={restoring.backup} onClose={() => setRestoring(null)} />}
    </Card>
  );
}

/** One list of the Drive card: newest first (two at most), the newest flagged; `total` is how many of this kind are on Drive. */
function BackupList({ kind, title, total, items, empty, onRestore }: { kind: Kind; title: string; total: number; items: AndroidBackupInfo[]; empty: string; onRestore: (b: AndroidBackupInfo) => void }) {
  return (
    <section className="space-y-1" data-testid={`${kind}-list`}>
      <h4 className="text-sm font-semibold">{title} <span className="text-xs font-normal text-muted">({total.toLocaleString('en-US')})</span></h4>
      {items.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border p-3 text-center text-sm text-muted">{empty}</p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {items.map((b) => {
            const tooNew = b.schemaVersion !== null && b.schemaVersion > APP_SCHEMA_MAX;
            return (
              <li key={b.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 text-sm font-semibold">
                    {formatDateTime(b.createdAt)}
                    {b.newest && <span className="rounded-full bg-success-soft px-2 py-0.5 text-[11px] font-semibold text-success">الأحدث</span>}
                    {tooNew && <span className="rounded-full bg-warning-soft px-2 py-0.5 text-[11px] font-semibold text-warning">أحدث من البرنامج</span>}
                  </div>
                  <div className="ltr truncate text-start text-[11px] text-muted" title={b.name}>{b.name} · <span dir="rtl">{formatBytes(b.bytes)}</span></div>
                </div>
                <Button size="sm" variant="outline" disabled={tooNew} title={tooNew ? 'حدّث البرنامج أولًا' : kind === 'windows' ? 'استعادة نسخة الحاسوب' : 'استعادة نسخة الهاتف'} onClick={() => onRestore(b)}>استعادة</Button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/**
 * Restoring a phone backup replaces the whole Windows database, so the warning is red, the PIN is the phone's own 4 digits (four
 * boxes, Arabic digits accepted) and the button stays disabled until all four are there. The server stages the swap; the program
 * then restarts and applies it before the database opens.
 */
function DriveRestoreDialog({ kind, backup, onClose }: { kind: Kind; backup: AndroidBackupInfo; onClose: () => void }) {
  const win = kind === 'windows';
  const [digits, setDigits] = useState<string[]>(() => pinBoxes(''));
  const [restarting, setRestarting] = useState(false);
  const boxes = useRef<Array<HTMLInputElement | null>>([]);
  const restore = useSettingsWrite((pin: string) => driveBackupsApi.restore(kind, backup.id, pin), () => setRestarting(true));
  const pin = digits.join('');
  const ready = pinComplete(pin);

  const setDigit = (i: number, raw: string): void => {
    const d = cleanPinDigit(raw);
    if (d.length === 0) { setDigits((cur) => cur.map((c, j) => (j === i ? '' : c))); return; }
    if (d.length > 1) { const pasted = pinBoxes(d); setDigits(pasted); boxes.current[Math.min(PIN_BOXES - 1, d.length)]?.focus(); return; }   // a paste fills the boxes
    setDigits((cur) => cur.map((c, j) => (j === i ? d : c)));
    if (i < PIN_BOXES - 1) boxes.current[i + 1]?.focus();
  };

  if (restarting) {
    return (
      <DialogShell open onOpenChange={() => undefined} size="md" title="جارٍ إعادة تشغيل البرنامج">
        <p className="p-2 text-sm leading-7">تم تجهيز الاستعادة بنجاح. سيُغلق البرنامج ويُفتح من جديد خلال ثوانٍ، {win ? 'وستجد بيانات النسخة جاهزة.' : 'وستجد بيانات نسخة الهاتف جاهزة.'} <strong>لا تُغلق الجهاز الآن.</strong></p>
      </DialogShell>
    );
  }

  return (
    <DialogShell
      open onOpenChange={(o) => !o && !restore.isPending && onClose()} size="md" title={win ? 'استعادة نسخة الحاسوب' : 'استعادة نسخة الهاتف'}
      description={`${formatDateTime(backup.createdAt)} • ${formatBytes(backup.bytes)}`}
      footer={<>
        <Button variant="danger" disabled={!ready || restore.isPending} onClick={() => restore.mutate(pin)}>
          {restore.isPending ? 'جارٍ التجهيز…' : 'استعادة وإعادة التشغيل'}
        </Button>
        <Button variant="outline" disabled={restore.isPending} onClick={onClose}>إلغاء</Button>
      </>}
    >
      <div className="space-y-4">
        <div className="ltr truncate text-start text-[11px] text-muted" title={backup.name}>{backup.name}</div>
        <p className="rounded-lg bg-danger-soft p-3 text-sm leading-7 text-danger">
          <strong>ستغيّر الاستعادة جميع البيانات: العملاء والمخزون والموردين والصيانة والدرج وغيرها، وتستبدلها ببيانات النسخة على {win ? 'Google Drive' : 'الهاتف'}</strong>، وسيُعاد تشغيل البرنامج. الاستثناء: يبقى رمز قفل البرنامج وإعدادات القفل (القفل التلقائي وملخص شاشة القفل) كما هي على هذا الجهاز، ويُدمج الفنيون بالاسم: يحتفظ الفني الموجود برمزه، ويُضاف فني النسخة برمزه. أنشئ نسخة احتياطية من بيانات هذا الجهاز أولًا. وستُحفظ بياناتك الحالية تلقائيًا قبل الاستعادة.
        </p>
        {restore.isError ? <p role="alert" className="rounded-lg bg-warning-soft px-3 py-1.5 text-sm text-warning">⚠️ {userErrorText(restore.error, 'تعذّرت الاستعادة. تحقق من الرمز وحاول مرة أخرى.')}</p> : null}
        <div>
          <div className="mb-1 text-sm font-semibold">{win ? 'رمز النسخة (4 أرقام)' : 'الرمز السري على الهاتف'}</div>
          <div dir="ltr" className="flex justify-end gap-2">
            {Array.from({ length: PIN_BOXES }, (_, i) => (
              <input
                key={i} ref={(el) => { boxes.current[i] = el; }} value={digits[i] ?? ''} inputMode="numeric" autoComplete="off" maxLength={1}
                aria-label={`الرقم ${i + 1} من 4`} onChange={(e) => setDigit(i, e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Backspace' && !digits[i] && i > 0) { e.preventDefault(); setDigits((cur) => cur.map((c, j) => (j === i - 1 ? '' : c))); boxes.current[i - 1]?.focus(); } }}
                className="h-12 w-11 rounded-lg border border-border bg-background text-center text-xl font-bold"
              />
            ))}
          </div>
          <p className="mt-1 text-xs text-muted">4 أرقام، وتُقبل الأرقام العربية أيضًا (٠١٢٣).</p>
        </div>
      </div>
    </DialogShell>
  );
}
