import { Download, Loader2, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { useAppUpdate } from '../hooks/useAppUpdate';
import { useUpdateState } from '../hooks/useUpdateState';
import { applyUpdate, markUpdateSeen, onOpenUpdateDialog, parseNotes, seenUpdate, startUpdateDownload } from '../lib/updates';

/**
 * The «what's new» popup for a newer version (desktop app only). It opens by itself ONCE per new version, and again only when the sidebar's update card is pressed.
 * Pressing download starts a background download: the popup can be closed (X / «إخفاء») and the sidebar notice shows the progress. When the download is done
 * the popup opens again with «install now / later»: the app never closes by itself, only when the user chooses to install. Offline = nothing shows.
 */
export function UpdateNotice() {
  const u = useAppUpdate();
  const st = useUpdateState();
  const [open, setOpen] = useState(false);
  useEffect(() => { if (u && seenUpdate() !== u.version) { markUpdateSeen(u.version); setOpen(true); } }, [u]);   // marked on open (not on close), so quitting the app with the popup still open never brings it back
  useEffect(() => onOpenUpdateDialog(() => setOpen(true)), []);
  const prev = useRef(st.phase);
  useEffect(() => { if (prev.current === 'downloading' && st.phase === 'ready') setOpen(true); prev.current = st.phase; }, [st.phase]);   // download finished: ask what to do
  if (!u) return null;

  const close = (o: boolean) => { setOpen(o); if (!o) markUpdateSeen(u.version); };
  const notes = parseNotes(u.notes);
  const browserDownload = () => { void window.shopShell?.openUpdate?.(); };
  const start = () => { void startUpdateDownload(browserDownload); };

  const footer = st.phase === 'ready'
    ? <><Button onClick={applyUpdate}><RefreshCw size={16} />تثبيت الآن وإعادة التشغيل</Button><Button variant="ghost" onClick={() => close(false)}>لاحقاً</Button></>
    : st.phase === 'downloading'
      ? <><Button disabled><Loader2 size={16} className="animate-spin" />جاري التحميل {st.pct}%</Button><Button variant="ghost" onClick={() => close(false)}>إخفاء (يكمل في الخلفية)</Button></>
      : <><Button onClick={start}><Download size={16} />تحميل التحديث</Button><Button variant="ghost" onClick={() => close(false)}>لاحقاً</Button></>;

  return (
    <DialogShell
      open={open} onOpenChange={close}
      title={st.phase === 'ready' ? `التحديث ${u.version} جاهز للتثبيت` : `تحديث جديد: الإصدار ${u.version}`}
      description={st.phase === 'ready' ? 'اتحمّل بالكامل وبانتظار موافقتك' : 'في نسخة أحدث من البرنامج'}
      footer={footer}
    >
      {notes.length > 0 ? (
        <div className="space-y-2">
          <h3 className="text-sm font-bold text-primary">الجديد في هذا الإصدار</h3>
          <ul className="list-disc space-y-1.5 ps-5 text-sm">{notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
        </div>
      ) : <p className="text-sm text-muted">نسخة جديدة فيها تحسينات وإصلاحات.</p>}
      <p className="mt-4 text-xs text-muted">
        {st.phase === 'ready'
          ? 'لما تضغط «تثبيت الآن» البرنامج هيقفل ويتثبّت التحديث ويفتح تاني لوحده، فخلّص أي شغل مفتوح قبلها.'
          : 'بيانات محلك محفوظة. التحميل بيكمل في الخلفية وتقدر تقفل النافذة وتكمّل شغلك، ولما يخلص هنسألك تثبّت دلوقتي ولا بعدين.'}
      </p>
    </DialogShell>
  );
}
