import { useQuery, useQueryClient } from '@tanstack/react-query';
import { syncApi } from '@/api/sync';
import { formatDateTime } from '@/lib/dates';
import { useFeature } from '@/modules/license/hooks/useLicense';

const deviceName = (a: string | null): string => a === 'pc' ? 'الكمبيوتر' : a === 'android' ? 'الهاتف' : 'الجهاز الآخر';
const show = (v: string | null): string => {
  if (v === null || v === '') return '—';
  try { const p = JSON.parse(v) as unknown; return typeof p === 'object' ? 'قيمة سابقة' : String(p); } catch { return v; }
};

/** Same record edited on both devices: the customer chooses, on the home screen.
 *  Persists until chosen; sync queue keeps running meanwhile. */
export function ConflictChoicePopup() {
  const qc = useQueryClient();
  const syncAllowed = useFeature('sync');
  const review = useQuery({ queryKey: ['sync', 'review'], queryFn: syncApi.review, refetchInterval: 10_000, enabled: syncAllowed === true });
  const entry = (review.data ?? []).find((e) => e.column);
  if (!entry) return null;
  const choose = async (choice: 'kept' | 'lost'): Promise<void> => {
    await syncApi.reviewResolve(entry.id, choice);
    await qc.invalidateQueries({ queryKey: ['sync'] });
    await qc.invalidateQueries();
  };
  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-md rounded-2xl bg-card p-5 shadow-xl">
        <h2 className="text-lg font-extrabold">تعديلان على نفس العنصر</h2>
        <p className="mt-2 text-sm text-muted">
          اختر القيمة التي تبقى.
        </p>
        <div className="mt-4 grid gap-3">
          <button type="button" onClick={() => void choose('kept')} className="rounded-xl border border-border p-4 text-start hover:border-primary">
            <span className="block text-xs text-muted">{deviceName(entry.keptAuthor)} — القيمة الحالية</span>
            <span className="block text-lg font-bold">{show(entry.kept)}</span>
          </button>
          <button type="button" onClick={() => void choose('lost')} className="rounded-xl border border-border p-4 text-start hover:border-primary">
            <span className="block text-xs text-muted">{deviceName(entry.lostAuthor)} — {formatDateTime(entry.at)}</span>
            <span className="block text-lg font-bold">{show(entry.lost)}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
