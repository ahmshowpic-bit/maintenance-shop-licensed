import { Cloud, CloudOff, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { settingsApi } from '@/api/settings';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Input } from '@/components/ui/input';
import { formatDateTime } from '@/lib/dates';
import { useQueryClient } from '@tanstack/react-query';
import { setKeys, useCloudBackup } from '../hooks/useSettings';

const validCode = (v: string): boolean => /^\d{4}$/.test(v) || (v.length >= 8 && v.length <= 64);

/** Automatic Google Drive backup: status, back up now, link / unlink the Google account. The work itself runs in the program (daily, only when something changed). */
export function CloudBackupCard() {
  const qc = useQueryClient();
  const q = useCloudBackup();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const refresh = () => { void qc.invalidateQueries({ queryKey: setKeys.cloud }); };

  const act = async (fn: () => Promise<unknown>, okMsg: string) => {
    setBusy(true);
    try { await fn(); toast.success(okMsg); } catch (e) { toast.error(e instanceof Error ? e.message : 'تعذّر تنفيذ العملية'); } finally { setBusy(false); setConfirmOff(false); refresh(); }
  };
  const connect = (first: boolean) => {
    if (first && !validCode(code)) return toast.error('اكتب 4 أرقام، أو عبارة من 8 إلى 64 حرفاً');
    void act(async () => { await settingsApi.cloudConnect(first ? code : undefined); setCode(''); }, 'تم ربط حساب Google');
  };

  const s = q.data;
  if (q.isError) return <Card className="p-4"><h2 className="text-lg font-bold">نسخ احتياطي تلقائي على Google Drive</h2><p role="alert" className="mt-2 text-sm text-danger">{q.error.message}</p></Card>;
  if (!s) return <Card className="p-4"><h2 className="text-lg font-bold">نسخ احتياطي تلقائي على Google Drive</h2><p className="mt-2 text-sm text-muted">جارٍ التحميل…</p></Card>;
  const connected = s.state === 'connected';

  return (
    <Card className="space-y-2.5 p-4">
      <h2 className="flex items-center gap-2 text-lg font-bold">{connected ? <Cloud size={18} /> : <CloudOff size={18} />}نسخ احتياطي تلقائي على Google Drive</h2>

      {!s.available ? <p className="rounded-lg bg-warning-soft px-3 py-1.5 text-sm text-warning">غير مفعّل في هذا الإصدار.</p> : connected ? (
        <>
          <p className="rounded-lg bg-success-soft px-3 py-1.5 text-sm text-success">
            الحالة: متصل{s.lastSuccessAt ? ` • آخر نسخة: ${formatDateTime(s.lastSuccessAt)}` : ' • لم تتم أول نسخة بعد'}{s.running ? ' • جارٍ الرفع…' : ''}
          </p>
          {s.lastError && <p role="alert" className="rounded-lg bg-warning-soft px-3 py-1.5 text-sm text-warning">آخر محاولة فشلت، وهيحاول تاني تلقائياً{s.nextAttemptAt ? ` (${formatDateTime(s.nextAttemptAt)})` : ''}.</p>}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy || s.running} onClick={() => void act(() => settingsApi.cloudRun(), 'تمت المحاولة، شوف الحالة')}><RefreshCw size={15} />انسخ الآن</Button>
            {confirmOff
              ? <Button size="sm" variant="danger" disabled={busy} onClick={() => void act(() => settingsApi.cloudDisconnect(), 'تم فصل الحساب')}>تأكيد فصل الحساب</Button>
              : <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirmOff(true)}>فصل الحساب</Button>}
          </div>
        </>
      ) : s.state === 'needs_reauth' ? (
        <>
          <p role="alert" className="rounded-lg bg-warning-soft px-3 py-1.5 text-sm text-warning">⚠️ إذن Google انتهى أو اتلغى. اربط الحساب تاني عشان النسخ يكمّل.</p>
          <Button size="sm" disabled={busy} onClick={() => connect(false)}>{busy ? 'جارٍ الربط… أكمل في المتصفح' : 'ربط حساب Google'}</Button>
        </>
      ) : (
        <>
          <p className="text-sm text-muted">بيرفع نسخة مشفّرة مرة يومياً (لو فيه تغييرات) على مساحة التطبيق الخاصة في حسابك على Drive، ومحدش غيرك يوصلها.</p>
          <Field htmlFor="cloud-code" label="رمز النسخة (4 أرقام، أو عبارة أطول من 8 حروف لأمان أعلى)" hint="هتحتاجه لاسترجاع النسخة على جهاز تاني. احتفظ بيه.">
            <Input id="cloud-code" type="password" autoComplete="off" dir="ltr" value={code} maxLength={64} onChange={(e) => setCode(e.target.value)} />
          </Field>
          <Button size="sm" disabled={busy} onClick={() => connect(true)}>{busy ? 'جارٍ الربط… أكمل في المتصفح' : 'ربط حساب Google'}</Button>
        </>
      )}
    </Card>
  );
}
