import { Copy } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Textarea } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { copyText } from '@/lib/clipboard';
import { useActivate, useLicense } from '../hooks/useLicense';
import { ENTITLEMENT_LABEL } from './FeatureLocked';
import { stateLabel } from '../lib/licenseNotice';
import { userErrorText } from '@/lib/userError';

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
  const copyHardware = async () => {
    if (!s?.hardwareId) return;
    if (await copyText(s.hardwareId)) toast.success('تم نسخ كود مكوّنات الجهاز');
    else toast.error('تعذّر النسخ، انسخ الكود يدويًا');
  };
  const submit = () => {
    setError('');
    if (!code.trim()) return setError('الصق كود التفعيل أولًا');
    activate.mutate(code, {
      onSuccess: () => { setCode(''); toast.success('تم تحديث الترخيص'); },
      onError: (e) => setError(userErrorText(e, 'تعذّر التفعيل، حاول مرة أخرى')),
    });
  };

  return (
    <Card className="space-y-3 p-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-bold">الترخيص</h2>
        {s && <Badge className={cn(TONE[stateLabel[s.state].tone])}>{stateLabel[s.state].text}</Badge>}
      </div>
      {q.isError ? <p role="alert" className="text-danger">{userErrorText(q.error, 'تعذّر تحميل حالة الترخيص.')}</p>
        : !s ? <p className="text-muted">جارٍ التحميل…</p>
        : (
          <>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-lg bg-background p-3 text-sm">
              <div><dt className="text-xs text-muted">صاحب الترخيص</dt><dd className="font-semibold">{s.owner ?? '—'}</dd></div>
              <div><dt className="text-xs text-muted">نوع الترخيص</dt><dd className="font-semibold">{s.plan === 'lifetime' ? 'مدى الحياة' : s.plan === 'term' ? 'محدد المدة' : '—'}</dd></div>
              <div><dt className="text-xs text-muted">ينتهي في</dt><dd className="font-semibold"><span className="ltr">{s.expiresAt ?? '—'}</span></dd></div>
              <div><dt className="text-xs text-muted">الأيام المتبقية</dt><dd className="font-semibold">{s.daysLeft ?? '—'}</dd></div>
              <div><dt className="text-xs text-muted">مرات التفعيل</dt><dd className="font-semibold">{s.activations ?? '—'}</dd></div>
              <div className="col-span-2"><dt className="text-xs text-muted">المميزات المشمولة</dt><dd className="font-semibold">{s.features.length === 0 ? 'لا توجد مميزات إضافية' : s.features.map((f) => ENTITLEMENT_LABEL[f]).join('، ')}</dd></div>
            </dl>
            <p className="text-xs text-muted">{s.message}</p>

            <Field label="كود هذا الجهاز (أرسله عند طلب التجديد)" htmlFor="lic-device">
              <div className="flex gap-2">
                <output id="lic-device" className="ltr flex h-9 min-w-0 flex-1 items-center rounded-lg border border-border bg-background px-3 font-mono text-sm select-all">{s.deviceId}</output>
                <Button variant="outline" size="sm" className="h-9" onClick={() => void copyId()}><Copy size={15} />نسخ</Button>
              </div>
            </Field>

            {s.hardwareId ? (
              <Field label="كود مكوّنات الجهاز (أرسله عند طلب ترخيص مدى الحياة)" htmlFor="lic-hardware">
                <div className="flex gap-2">
                  <output id="lic-hardware" className="ltr flex h-9 min-w-0 flex-1 items-center overflow-hidden rounded-lg border border-border bg-background px-3 font-mono text-xs select-all">{s.hardwareId}</output>
                  <Button variant="outline" size="sm" className="h-9" onClick={() => void copyHardware()}><Copy size={15} />نسخ</Button>
                </div>
              </Field>
            ) : (
              <p className="text-xs text-muted">كود مكوّنات الجهاز غير متاح على هذا الجهاز، فلا يمكن تفعيل ترخيص مدى الحياة عليه.</p>
            )}

            <Field label="كود التجديد (الصق الرسالة كما وصلتك)" htmlFor="lic-code" error={error || undefined}>
              <div className="flex gap-2">
                <Textarea id="lic-code" dir="ltr" rows={2} className="h-14 min-h-14 flex-1 resize-none font-mono text-xs" value={code} onChange={(e) => setCode(e.target.value)} placeholder="LIC1...." />
                <Button className="h-14" disabled={activate.isPending || !code.trim()} onClick={submit}>{activate.isPending ? 'جارٍ التفعيل…' : 'تفعيل / تجديد'}</Button>
              </div>
            </Field>
          </>
        )}
    </Card>
  );
}
