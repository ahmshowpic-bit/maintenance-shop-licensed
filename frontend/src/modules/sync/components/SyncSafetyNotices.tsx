import { useQuery } from '@tanstack/react-query';
import { syncApi } from '@/api/sync';
import { AppLink as Link } from '@/components/AppLink';
import { formatEgp } from '@/lib/money';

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
  const mismatches = q.data ?? [];
  if (!mismatches.length) return null;
  return (
    <section role="alert" className="rounded-xl border border-warning/60 bg-warning-soft/50 p-4">
      <h2 className="font-bold text-warning">أرقام الجهازين مختلفة</h2>
      <p className="mt-1 text-sm">لا توجد تغييرات معلّقة. الأرقام دي مختلفة بين الجهازين. لو فضلت مختلفة بعد ما تفتح الاتنين مع بعض، ابعت تشخيص المزامنة للدعم:</p>
      <ul className="mt-2 space-y-1 text-sm">
        {mismatches.map((m) => <li key={m.key}><strong>{m.label}:</strong> {formatEgp(m.own)} هنا، {formatEgp(m.peer)} على الجهاز الآخر</li>)}
      </ul>
    </section>
  );
}
