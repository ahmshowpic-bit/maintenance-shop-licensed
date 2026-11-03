import { useQuery } from '@tanstack/react-query';
import { Download, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { markUpdateSeen, parseNotes, seenUpdate, type AppUpdate } from '../lib/updates';

/**
 * Update notice (desktop app only). A little after the app opens it asks the main process whether a newer version is published on the store:
 * if so, a popup lists what's new (once per version) and a button stays in the sidebar until the app is updated. Offline = nothing shows.
 */
export function UpdateNotice() {
  const check = window.shopShell?.checkForUpdate;
  const q = useQuery<AppUpdate | null>({
    queryKey: ['app-update'],
    queryFn: () => window.shopShell!.checkForUpdate!(),
    enabled: !!check,
    retry: false, staleTime: 6 * 3_600_000, refetchInterval: 6 * 3_600_000, refetchOnWindowFocus: false,
  });
  const u = q.data ?? null;
  const [open, setOpen] = useState(false);
  useEffect(() => { if (u && seenUpdate() !== u.version) setOpen(true); }, [u]);
  if (!u) return null;

  const close = (o: boolean) => { setOpen(o); if (!o) markUpdateSeen(u.version); };
  const notes = parseNotes(u.notes);
  const download = () => { void window.shopShell?.openUpdate?.(); close(false); };

  return (
    <>
      <div className="mx-3 mt-3">
        <button type="button" onClick={() => setOpen(true)} className="flex w-full items-center gap-2 rounded-lg border border-emerald-400/50 bg-success/25 px-2 py-1.5 text-start text-white transition-colors hover:bg-success/35">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-success" aria-hidden="true"><Sparkles size={15} /></span>
          <span className="min-w-0 flex-1">
            <span className="block text-xs leading-4 font-bold">تحديث جديد متاح</span>
            <span className="block text-[10px] leading-3.5 text-white/75" dir="ltr">v{u.version}</span>
          </span>
        </button>
      </div>
      <DialogShell
        open={open} onOpenChange={close} title={`تحديث جديد: الإصدار ${u.version}`} description="في نسخة أحدث من البرنامج"
        footer={<><Button onClick={download}><Download size={16} />تحميل التحديث</Button><Button variant="ghost" onClick={() => close(false)}>لاحقاً</Button></>}
      >
        {notes.length > 0 ? (
          <div className="space-y-2">
            <h3 className="text-sm font-bold text-primary">الجديد في هذا الإصدار</h3>
            <ul className="list-disc space-y-1.5 ps-5 text-sm">{notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
          </div>
        ) : <p className="text-sm text-muted">نسخة جديدة فيها تحسينات وإصلاحات.</p>}
        <p className="mt-4 text-xs text-muted">بيانات محلك محفوظة: نزّل ملف التثبيت وشغّله فوق النسخة الحالية، وخد نسخة احتياطية قبلها لو حابب.</p>
      </DialogShell>
    </>
  );
}
