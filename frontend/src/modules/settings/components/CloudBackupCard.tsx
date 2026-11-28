import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { settingsApi } from '@/api/settings';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { formatDateTime } from '@/lib/dates';
import { formatBytes } from '../lib/backupForm';
import { cloudProgressView } from '../lib/cloudProgress';
import { useSettingsWrite } from '../hooks/useSettings';

const KEY = ['settings', 'cloud-backup'] as const;

/** Automatic backup to the owner's Google Drive (hidden app folder). The real reason of a failure is shown here and in a toast. */
export function CloudBackupCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: settingsApi.cloudStatus, refetchInterval: (query) => (query.state.data?.state === 'connecting' ? 2000 : query.state.data?.busy ? 1000 : 30_000) });
  const [code, setCode] = useState('');
  const refresh = () => { void qc.invalidateQueries({ queryKey: KEY }); };
  const connect = useSettingsWrite((c: string) => settingsApi.cloudConnect(c), () => { toast.info('كمّل الموافقة في المتصفح'); refresh(); });
  const run = useSettingsWrite(() => settingsApi.cloudRun(), () => { toast.success('تم رفع نسخة على Google Drive'); refresh(); });
  const off = useSettingsWrite(() => settingsApi.cloudDisconnect(), () => { toast.success('تم فصل الحساب'); refresh(); });

  // a failure that happens in the browser step arrives through the status: show its real reason once
  const shown = useRef<string | null>(null);
  const err = q.data?.lastError?.message ?? null;
  useEffect(() => { if (err && err !== shown.current) toast.error(err, { duration: 12_000 }); shown.current = err; }, [err]);

  const s = q.data;
  const state = s?.state ?? 'disconnected';
  const linked = state === 'connected' || state === 'needs_reauth';
  const prog = cloudProgressView(s?.progress, !!s?.busy || run.isPending);
  return (
    <Card className="space-y-2.5 p-4">
      <h2 className="text-lg font-bold">نسخ احتياطي تلقائي على Google Drive</h2>
      {q.isError ? <p role="alert" className="text-sm text-danger">{q.error.message}</p> : null}
      <p className="text-sm">الحالة: {state === 'connected' ? '✅ متصل' : state === 'connecting' ? '⏳ جارٍ الربط… كمّل في المتصفح' : state === 'needs_reauth' ? '⚠️ لازم تعيد الربط' : 'غير متصل'}</p>
      {linked && (
        <p className="text-sm text-muted">
          {s?.lastBackupAt ? `آخر نسخة: ${formatDateTime(s.lastBackupAt)}${s.lastBytes ? ` • ${formatBytes(s.lastBytes)}` : ''}${s.count ? ` • ${s.count} نسخ محفوظة` : ''}` : 'لم يتم رفع نسخة بعد'}
        </p>
      )}
      {s?.lastError ? <p role="alert" dir="auto" className="rounded-lg bg-warning-soft px-3 py-1.5 text-sm text-warning">⚠️ {s.lastError.message}</p> : null}
      {prog ? (
        <div role="progressbar" aria-label={prog.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={prog.percent ?? undefined} className="space-y-1">
          <div className="h-2 w-full overflow-hidden rounded-full bg-border">
            <div className={`h-full rounded-full bg-primary transition-all ${prog.percent === null ? 'w-1/3 animate-pulse' : ''}`} style={prog.percent === null ? undefined : { width: `${prog.percent}%` }} />
          </div>
          <p className="text-xs text-muted">{prog.label}</p>
        </div>
      ) : null}
      {state === 'connected' && (
        <div className="flex gap-2">
          <Button size="sm" disabled={run.isPending || s?.busy} onClick={() => run.mutate(undefined as never)}>{run.isPending || s?.busy ? 'جارٍ النسخ…' : 'انسخ الآن'}</Button>
          <Button size="sm" variant="outline" disabled={off.isPending} onClick={() => off.mutate(undefined as never)}>فصل الحساب</Button>
        </div>
      )}
      {(state === 'disconnected' || state === 'needs_reauth') && (
        <div className="flex flex-wrap items-center gap-2">
          <input type="password" inputMode="numeric" maxLength={4} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} placeholder="رمز 4 أرقام" aria-label="رمز النسخة (4 أرقام)"
            className="h-9 w-32 rounded-lg border border-border bg-background px-2 text-center" />
          <Button size="sm" disabled={code.length !== 4 || connect.isPending} onClick={() => connect.mutate(code)}>ربط حساب Google</Button>
          {state === 'needs_reauth' && <Button size="sm" variant="outline" disabled={off.isPending} onClick={() => off.mutate(undefined as never)}>فصل الحساب</Button>}
        </div>
      )}
      <p className="text-xs text-muted">بيطلب رمز النسخة (4 أرقام) عند الربط. الملفات مخفية في مساحة التطبيق على حسابك ومحمية بنفس الرمز.</p>
    </Card>
  );
}
