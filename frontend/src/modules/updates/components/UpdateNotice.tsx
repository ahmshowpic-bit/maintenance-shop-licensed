import { Download } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { useAppUpdate } from '../hooks/useAppUpdate';
import { markUpdateSeen, onOpenUpdateDialog, parseNotes, seenUpdate } from '../lib/updates';

/**
 * The «what's new» popup for a newer version (desktop app only). It opens by itself ONCE per new version, and again only when the sidebar's update card is pressed (that card shows up in the hourly notice rotation, see SmartAlertsPanel). It takes no room in the sidebar. Offline = nothing shows.
 */
export function UpdateNotice() {
  const u = useAppUpdate();
  const [open, setOpen] = useState(false);
  useEffect(() => { if (u && seenUpdate() !== u.version) { markUpdateSeen(u.version); setOpen(true); } }, [u]);   // marked on open (not on close), so quitting the app with the popup still open never brings it back
  useEffect(() => onOpenUpdateDialog(() => setOpen(true)), []);
  if (!u) return null;

  const close = (o: boolean) => { setOpen(o); if (!o) markUpdateSeen(u.version); };
  const notes = parseNotes(u.notes);
  const download = () => { void window.shopShell?.openUpdate?.(); close(false); };

  return (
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
  );
}
