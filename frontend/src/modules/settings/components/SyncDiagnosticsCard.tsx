import { useEffect, useState } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import { downloadFile } from '@/api/client';
import { syncApi, type SyncDiagLine } from '@/api/sync';

/**
 * «تشخيص المزامنة»: the recorder he asked for, where he can reach it.
 *
 * It exists so that a stall says which gate it died at instead of leaving «جارٍ المزامنة» on screen. It is deliberately
 * removable: switching it off stops recording and deletes the file, and the whole card can be deleted without touching
 * anything else. Nothing here contains a credential, a token, a phone number or a customer's name — the backend masks
 * them before a line is kept.
 */
export function SyncDiagnosticsCard() {
  const [open, setOpen] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [lines, setLines] = useState<SyncDiagLine[]>([]);
  const [busy, setBusy] = useState<'flag' | 'clear' | 'copy' | 'save' | null>(null);

  const load = async (): Promise<void> => {
    try { const d = await syncApi.diag(); setEnabled(d.enabled); setLines(d.lines); } catch { /* the card stays quiet */ }
  };
  useEffect(() => { if (open) void load(); }, [open]);
  useEffect(() => { if (!open) return; const t = setInterval(() => { void load(); }, 5_000); return () => clearInterval(t); }, [open]);

  const toggle = async (on: boolean): Promise<void> => {
    setBusy('flag');
    try { const d = await syncApi.diagFlag(on); setEnabled(d.enabled); await load(); toast.success(on ? 'تم تشغيل تسجيل التشخيص.' : 'تم إيقاف التسجيل وحذف السجل.'); }
    catch { toast.error('تعذّر تغيير حالة التسجيل. حاول مرة أخرى.'); }
    finally { setBusy(null); }
  };
  const clear = async (): Promise<void> => {
    setBusy('clear');
    try { await syncApi.diagClear(); await load(); toast.success('تم تفريغ السجل.'); }
    catch { toast.error('تعذّر تفريغ السجل.'); }
    finally { setBusy(null); }
  };
  const text = (): string => lines.map((l) => [l.at, l.gate, l.outcome, l.ms !== undefined ? `${l.ms}ms` : '', l.sent !== undefined ? `sent=${l.sent} recv=${l.received ?? 0}` : '', l.error ?? ''].filter(Boolean).join(' | ')).join('\n');
  const copy = async (): Promise<void> => {
    setBusy('copy');
    try { await navigator.clipboard.writeText(text()); toast.success('تم نسخ السجل.'); }
    catch { toast.error('تعذّر النسخ. استخدم زر التنزيل.'); }
    finally { setBusy(null); }
  };
  const save = async (): Promise<void> => {
    setBusy('save');
    try { await downloadFile('/sync/diag/export', 'sync-diagnostics.txt'); toast.success('تم تنزيل ملف التشخيص.'); }
    catch { toast.error('تعذّر تنزيل الملف.'); }
    finally { setBusy(null); }
  };

  return (
    <Card className="p-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-bold">تشخيص المزامنة</h2>
        <Button size="sm" variant="outline" onClick={() => setOpen((v) => !v)}>{open ? 'إخفاء' : 'عرض السجل'}</Button>
      </div>
      <p className="mt-1 text-xs leading-6 text-muted">
        سجل يوضح أين وصلت المزامنة وأين توقفت. لا يحتوي على كلمات مرور ولا على أرقام عملاء.
      </p>
      {open ? (
        <div className="mt-3 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" disabled={busy === 'flag'} onClick={() => void toggle(!enabled)}>{enabled ? 'إيقاف التسجيل' : 'تشغيل التسجيل'}</Button>
            <Button size="sm" variant="outline" disabled={busy === 'copy' || !lines.length} onClick={() => void copy()}>نسخ</Button>
            <Button size="sm" variant="outline" disabled={busy === 'save'} onClick={() => void save()}>تنزيل ملف</Button>
            <Button size="sm" variant="outline" disabled={busy === 'clear' || !lines.length} onClick={() => void clear()}>تفريغ</Button>
            <span className="text-xs text-muted">{enabled ? 'التسجيل يعمل' : 'التسجيل متوقف'} · {lines.length} سطر</span>
          </div>
          <div dir="ltr" className="max-h-64 overflow-auto rounded-lg border border-border bg-background p-2 text-[11px] leading-5">
            {lines.length === 0 ? <p className="text-muted">لا يوجد سجل بعد.</p> : lines.slice().reverse().map((l, i) => (
              <p key={`${l.at}-${i}`} className="whitespace-pre-wrap break-words">
                <span className="text-muted">{l.at.slice(11, 19)}</span>{' '}
                <span className={l.outcome === 'ok' ? 'text-green-600' : l.outcome === 'blocked' || l.outcome === 'failed' || l.outcome === 'ok-with-errors' ? 'text-warning' : 'text-muted'}>{l.outcome}</span>{' '}
                <span className="font-bold">{l.gate}</span>
                {l.sent !== undefined ? ` sent=${l.sent} recv=${l.received ?? 0}` : ''}
                {l.ms !== undefined ? ` ${l.ms}ms` : ''}
                {l.closedWaiting !== undefined || l.openWaiting !== undefined ? ` waiting-closed=${l.closedWaiting ?? 0} waiting-open=${l.openWaiting ?? 0} waiting-resolved=${l.waitingResolved ?? 0}/${l.waitingCandidates ?? 0}` : ''}
                {l.bootstrap ? ` boot=${l.bootstrap}${l.detail ? `/${l.detail}` : ''}` : ''}
                {l.error ? ` — ${l.error}` : ''}
              </p>
            ))}
          </div>
        </div>
      ) : null}
    </Card>
  );
}
