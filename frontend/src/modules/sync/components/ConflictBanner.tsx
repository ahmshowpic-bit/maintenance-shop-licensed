import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import { syncApi, type SyncConflict } from '@/api/sync';
import { Button } from '@/components/ui/button';
import { formatDateTime } from '@/lib/dates';
import { useFeature } from '@/modules/license/hooks/useLicense';
import { columnLabel } from '@/modules/settings/lib/syncLabels';

const deviceName = (a: string | null): string => (a === 'pc' ? 'الكمبيوتر' : a === 'android' ? 'الهاتف' : 'الجهاز الآخر');
const show = (v: unknown): string => {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'object') return 'قيمة سابقة';
  return String(v);
};

/**
 * «تعارض في …»: a row both devices changed, said at the top of the app rather than buried in the sync card.
 *
 * It appears only for a genuine conflict — the same row edited on both sides — because that is the only thing the merge
 * files here. Tapping opens the two versions with the differing fields marked, one row at a time, and the choice is final
 * for that row. «بعدين» hides the banner but the conflict stays counted in the sync card: nothing is dismissed silently.
 */
export function ConflictBanner() {
  const qc = useQueryClient();
  const syncAllowed = useFeature('sync');
  const [open, setOpen] = useState(false);
  const [later, setLater] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const q = useQuery({
    queryKey: ['sync', 'conflicts', 'banner'],
    queryFn: syncApi.conflicts,
    refetchInterval: 15_000,
    enabled: syncAllowed === true,
  });
  const all = (q.data ?? []).filter((c) => c.reason === 'changed-here');
  const shown = all.filter((c) => !later.includes(c.id));
  if (!shown.length) return null;

  const choose = async (c: SyncConflict, choice: 'local' | 'remote'): Promise<void> => {
    setBusy(true);
    try {
      await syncApi.resolve(c.id, choice);
      await qc.invalidateQueries();
    } finally { setBusy(false); }
  };

  return (
    <>
      <div role="status" className="mb-3 flex flex-wrap items-center gap-3 rounded-xl border border-warning/50 bg-warning-soft/50 px-4 py-2.5 text-sm">
        <TriangleAlert size={18} className="text-warning" aria-hidden="true" />
        <span className="font-bold">تعارض في {shown[0]!.label || 'سجل'}</span>
        {shown.length > 1 ? <span className="text-xs text-muted">و{shown.length - 1} غيرها</span> : null}
        <span className="text-xs text-muted">اتعدّل على الجهازين. اختار النسخة اللي تفضل.</span>
        <span className="ms-auto flex gap-2">
          <Button size="sm" onClick={() => setOpen(true)}>اعرض النسختين</Button>
          <Button size="sm" variant="ghost" onClick={() => setLater((prev) => [...prev, ...shown.map((c) => c.id)])}>بعدين</Button>
        </span>
      </div>

      {open ? (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4">
          <div className="mt-10 w-full max-w-2xl rounded-2xl bg-card p-5 shadow-xl">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-lg font-extrabold">تعارض في {shown[0]!.label || 'سجل'}</h2>
              <span className="text-xs text-muted">{shown.length > 1 ? `1 من ${shown.length}` : ''}</span>
            </div>
            {shown.slice(0, 1).map((c) => (
              <div key={c.id} className="mt-3 space-y-3">
                <p className="text-xs text-muted">آخر تعديل: {formatDateTime(c.at)} · جاء من {deviceName(c.peer)}</p>
                <div className="overflow-x-auto rounded-lg border border-border">
                  <table className="w-full text-sm">
                    <thead className="border-b border-border bg-background/70">
                      <tr><th className="px-3 py-2 text-start text-xs font-bold text-muted">الحقل</th><th className="px-3 py-2 text-start text-xs font-bold text-muted">نسخة هذا الجهاز</th><th className="px-3 py-2 text-start text-xs font-bold text-muted">{deviceName(c.peer)}</th></tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {c.fields.map((f) => (
                        <tr key={f.column}>
                          <td className="px-3 py-2 text-xs text-muted">{columnLabel(f.column)}</td>
                          <td className="px-3 py-2 font-semibold">{show(f.local)}</td>
                          <td className="px-3 py-2 font-semibold">{show(f.remote)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {c.fields.length === 0 ? <p className="text-xs text-muted">الاتنين متطابقين في القيم الظاهرة — الفرق في تفاصيل داخلية. اختار أي نسخة.</p> : null}
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" disabled={busy} onClick={() => void choose(c, 'local')}>خلّي نسخة هذا الجهاز</Button>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => void choose(c, 'remote')}>خلّي نسخة {deviceName(c.peer)}</Button>
                  <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>بعدين</Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </>
  );
}
