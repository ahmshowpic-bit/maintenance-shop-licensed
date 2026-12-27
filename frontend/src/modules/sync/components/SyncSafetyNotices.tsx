import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { syncApi } from '@/api/sync';
import { AppLink as Link } from '@/components/AppLink';
import { Button } from '@/components/ui/button';
import { formatEgp } from '@/lib/money';
import { userErrorText } from '@/lib/userError';

/** The aggregate heartbeat is useful only while both devices are present and have no queued changes. */
export function SyncAttention() {
  const q = useQuery({ queryKey: ['sync', 'attention'], queryFn: syncApi.attention, refetchInterval: 30_000 });
  const count = (q.data?.rejected ?? 0) + (q.data?.filtered ?? 0) + (q.data?.dropped ?? 0);
  if (!count) return null;
  return (
    <Link to="/settings#sync-issues" className="flex items-center justify-between gap-3 rounded-xl border border-warning/50 bg-warning-soft px-4 py-3 text-sm font-semibold text-warning hover:border-warning" aria-label={`${count} تغييرات تحتاج مراجعة، افتح المزامنة`}>
      <span>{count} تغييرات تحتاج مراجعة</span>
      <span className="shrink-0 underline">اعرضها</span>
    </Link>
  );
}

/** Reads only the five aggregate figures already published on the device heartbeat. */
export function SyncHeadlineMismatch() {
  const q = useQuery({ queryKey: ['sync', 'headline-mismatches'], queryFn: syncApi.headlineMismatches, refetchInterval: 30_000 });
  const [sessionId, setSessionId] = useState('');
  const [busy, setBusy] = useState(false);
  const startCompare = async (): Promise<void> => {
    setBusy(true);
    try {
      const session = await syncApi.compareResendCreate();
      setSessionId(session.sessionId);
      toast.success('بدأت مقارنة القوائم. انقل المعرّف إلى الجهاز الآخر.');
    } catch (e) {
      toast.error(userErrorText(e, 'تعذّر بدء المقارنة. تحقق من اتصال الجهازين وحاول مرة أخرى.'));
    } finally { setBusy(false); }
  };
  const mismatches = q.data ?? [];
  if (!mismatches.length && !sessionId) return null;
  return (
    <section role="alert" className="rounded-xl border border-warning/60 bg-warning-soft/50 p-4">
      {mismatches.length ? (
        <>
          <h2 className="font-bold text-warning">أرقام الجهازين مختلفة</h2>
          <p className="mt-1 text-sm">لا توجد تغييرات معلّقة. الأرقام دي مختلفة بين الجهازين:</p>
          <ul className="mt-2 space-y-1 text-sm">
            {mismatches.map((m) => <li key={m.key}><strong>{m.label}:</strong> {formatEgp(m.own)} هنا، {formatEgp(m.peer)} على الجهاز الآخر</li>)}
          </ul>
          <Button className="mt-3" size="sm" disabled={busy} onClick={() => void startCompare()}>
            {busy ? 'جارٍ بدء المقارنة…' : 'بدء مقارنة كاملة الآن'}
          </Button>
        </>
      ) : null}
      {sessionId ? <p className="mt-3 break-all text-sm">جلسة المقارنة: <strong>{sessionId}</strong>. أدخل هذا المعرّف في إعدادات المزامنة على الجهاز الآخر لإرسال قائمته.</p> : null}
    </section>
  );
}
