import { Copy } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { ApiError } from '@/api/client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Textarea } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { useActivate, useLicense } from '../hooks/useLicense';
import { stateLabel } from '../lib/licenseNotice';

/**
 * Inside Electron the app denies every browser permission on purpose, which includes navigator.clipboard.
 * So: try the modern API, and fall back to a hidden textarea + execCommand('copy'), which needs no permission.
 */
async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* denied: use the fallback */ }
  const ta = document.createElement('textarea');
  ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  try { return document.execCommand('copy'); } catch { return false; } finally { ta.remove(); }
}

const TONE = { ok: 'bg-success-soft text-success', warn: 'bg-warning-soft text-warning', bad: 'bg-danger-soft text-danger' } as const;

/** Settings → license: who it belongs to, when it ends, this PC's device code, and a box to paste a renewal code. */
export function LicenseCard() {
  const q = useLicense();
  const activate = useActivate();
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const s = q.data;

  const copyId = async () => {
    if (!s) return;
    if (await copyText(s.deviceId)) toast.success('تم نسخ كود الجهاز');
    else toast.error('تعذّر النسخ، انسخ الكود يدويًا');
  };
  const submit = () => {
    setError('');
    if (!code.trim()) return setError('الصق كود التفعيل أولًا');
    activate.mutate(code, {
      onSuccess: () => { setCode(''); toast.success('تم تحديث الترخيص'); },
      onError: (e) => setError(e instanceof ApiError ? e.message : 'تعذّر التفعيل، حاول مرة أخرى'),
    });
  };

  return (
    <Card className="space-y-4 p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-bold">الترخيص</h2>
        {s && <Badge className={cn(TONE[stateLabel[s.state].tone])}>{stateLabel[s.state].text}</Badge>}
      </div>
      {q.isError ? <p role="alert" className="text-danger">تعذّر تحميل حالة الترخيص: {q.error.message}</p>
        : !s ? <p className="text-muted">جارٍ التحميل…</p>
        : (
          <>
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
              <div><dt className="text-muted">صاحب الترخيص</dt><dd className="font-semibold">{s.owner ?? '—'}</dd></div>
              <div><dt className="text-muted">ينتهي في</dt><dd className="font-semibold"><span className="ltr">{s.expiresAt ?? '—'}</span></dd></div>
              <div><dt className="text-muted">الأيام المتبقية</dt><dd className="font-semibold">{s.daysLeft ?? '—'}</dd></div>
              <div><dt className="text-muted">مرات التفعيل</dt><dd className="font-semibold">{s.activations ?? '—'}</dd></div>
            </dl>
            <p className="text-sm text-muted">{s.message}</p>

            <Field label="كود هذا الجهاز" htmlFor="lic-device" hint="أرسله لنا عند طلب التجديد">
              <div className="flex gap-2">
                <output id="lic-device" className="ltr flex h-10 flex-1 items-center rounded-lg border border-border bg-background px-3 font-mono text-sm select-all">{s.deviceId}</output>
                <Button variant="outline" onClick={() => void copyId()}><Copy size={16} />نسخ</Button>
              </div>
            </Field>

            <Field label="كود التجديد" htmlFor="lic-code" error={error || undefined} hint="الصق الرسالة التي وصلتك كما هي">
              <Textarea id="lic-code" dir="ltr" className="font-mono text-xs" value={code} onChange={(e) => setCode(e.target.value)} placeholder="LIC1...." />
            </Field>
            <Button disabled={activate.isPending || !code.trim()} onClick={submit}>{activate.isPending ? 'جارٍ التفعيل…' : 'تفعيل / تجديد'}</Button>
          </>
        )}
    </Card>
  );
}
