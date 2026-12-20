import { useQuery, useQueryClient } from '@tanstack/react-query';
import { syncApi } from '@/api/sync';
import { formatDateTime } from '@/lib/dates';
import { useFeature } from '@/modules/license/hooks/useLicense';
import { TABLE_LABEL, columnLabel } from '../../settings/lib/syncLabels';

const deviceName = (a: string | null): string => a === 'pc' ? 'الكمبيوتر' : a === 'android' ? 'الهاتف' : 'الجهاز الآخر';
const show = (v: string | null): string => {
  if (v === null || v === '') return '—';
  try { const p = JSON.parse(v) as unknown; return typeof p === 'object' ? 'قيمة سابقة' : String(p); } catch { return v; }
};

/**
 * Same record edited on both devices: the customer chooses, on the home screen.
 * Persists until chosen; sync queue keeps running meanwhile.
 *
 * ONE question at a time, and it says WHICH field of WHICH record it is about. It used to show only two values and the
 * device they came from, so a value from one field read as if it belonged to another: he answered a question about
 * «الهاتف» while the dialog was showing the shop's address. And it appeared for every field in turn, so a shop that had
 * just paired was walked through a stream of windows; the count is on screen now, and a field with nothing on the other
 * side is not a question at all (merge.ts never files one).
 */
export function ConflictChoicePopup() {
  const qc = useQueryClient();
  const syncAllowed = useFeature('sync');
  const review = useQuery({ queryKey: ['sync', 'review'], queryFn: syncApi.review, refetchInterval: 10_000, enabled: syncAllowed === true });
  // One question at a time, oldest first: a losing value that is nothing at all is not a question he can answer.
  const queue = (review.data ?? []).filter((e): e is typeof e & { column: string } => !!e.column && e.lost !== null && e.lost !== '');
  const entry = queue[0];
  if (!entry) return null;
  const field = columnLabel(entry.column);
  const record = TABLE_LABEL[entry.tbl] ?? 'بيانات';
  const choose = async (choice: 'kept' | 'lost'): Promise<void> => {
    await syncApi.reviewResolve(entry.id, choice);
    await qc.invalidateQueries({ queryKey: ['sync'] });
    await qc.invalidateQueries();
  };
  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-md rounded-2xl bg-card p-5 shadow-xl">
        <h2 className="text-lg font-extrabold">تعديلان على نفس العنصر</h2>
        <p className="mt-1 text-xs text-muted">{record}: {field}</p>
        <p className="mt-2 text-sm text-muted">اختر القيمة التي تبقى.</p>
        <div className="mt-4 grid gap-3">
          <button type="button" onClick={() => void choose('kept')} className="rounded-xl border border-border p-4 text-start hover:border-primary">
            <span className="block text-xs text-muted">{field}: {deviceName(entry.keptAuthor)}، القيمة الحالية</span>
            <span className="block text-lg font-bold">{show(entry.kept)}</span>
          </button>
          <button type="button" onClick={() => void choose('lost')} className="rounded-xl border border-border p-4 text-start hover:border-primary">
            <span className="block text-xs text-muted">{field}: {deviceName(entry.lostAuthor)}، {formatDateTime(entry.at)}</span>
            <span className="block text-lg font-bold">{show(entry.lost)}</span>
          </button>
        </div>
        <p className="mt-3 text-[11px] leading-6 text-muted">
          سؤال 1 من {queue.length}: يُعرض واحد في كل مرة، والباقي بعده.
        </p>
      </div>
    </div>
  );
}
