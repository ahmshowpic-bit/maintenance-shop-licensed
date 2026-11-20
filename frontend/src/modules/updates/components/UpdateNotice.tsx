import { Download, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { useAppUpdate } from '../hooks/useAppUpdate';
import { markUpdateSeen, onOpenUpdateDialog, parseNotes, seenUpdate } from '../lib/updates';

/**
 * The «what's new» popup for a newer version (desktop app only). It opens by itself ONCE per new version, and again only when the sidebar's update card is pressed (that card is always shown in the sidebar notices, see SmartAlertsPanel). It takes no room in the sidebar. Offline = nothing shows.
 */
export function UpdateNotice() {
  const u = useAppUpdate();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);   // null = idle, 0-100 = downloading the installer
  useEffect(() => { if (u && seenUpdate() !== u.version) { markUpdateSeen(u.version); setOpen(true); } }, [u]);   // marked on open (not on close), so quitting the app with the popup still open never brings it back
  useEffect(() => onOpenUpdateDialog(() => setOpen(true)), []);
  if (!u) return null;

  const close = (o: boolean) => { setOpen(o); if (!o) markUpdateSeen(u.version); };
  const notes = parseNotes(u.notes);
  const browserDownload = () => { void window.shopShell?.openUpdate?.(); close(false); };
  /** Preferred path: the app downloads the installer, runs it silently and restarts itself. If that fails we fall back to the browser download. */
  const install = async () => {
    const shell = window.shopShell;
    if (!shell?.installUpdate) { browserDownload(); return; }
    setBusy(0);
    const stop = shell.onUpdateProgress?.((p) => setBusy(p));
    try { if (!(await shell.installUpdate())) { setBusy(null); browserDownload(); } }
    catch { setBusy(null); browserDownload(); }
    finally { stop?.(); }
  };

  return (
    <DialogShell
      open={open} onOpenChange={(o) => { if (busy === null) close(o); }} title={`تحديث جديد: الإصدار ${u.version}`} description="في نسخة أحدث من البرنامج"
      footer={<><Button onClick={() => { void install(); }} disabled={busy !== null}>{busy === null ? <><Download size={16} />تثبيت وإعادة التشغيل</> : <><Loader2 size={16} className="animate-spin" />{busy >= 100 ? 'جاري التثبيت…' : `جاري التحميل ${busy}%`}</>}</Button><Button variant="ghost" onClick={() => close(false)} disabled={busy !== null}>لاحقاً</Button></>}
    >
      {notes.length > 0 ? (
        <div className="space-y-2">
          <h3 className="text-sm font-bold text-primary">الجديد في هذا الإصدار</h3>
          <ul className="list-disc space-y-1.5 ps-5 text-sm">{notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
        </div>
      ) : <p className="text-sm text-muted">نسخة جديدة فيها تحسينات وإصلاحات.</p>}
      <p className="mt-4 text-xs text-muted">بيانات محلك محفوظة. هينزّل التحديث ويقفل البرنامج ويثبّته ويفتحه تاني لوحده، فخلّص أي شغل مفتوح قبل ما تضغط.</p>
    </DialogShell>
  );
}
