import type { SettingsData } from '@shared/types/settings';
import { Copy, EyeOff, ShieldCheck, UserRound } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { settingsApi } from '@/api/settings';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Input } from '@/components/ui/input';
import { copyText } from '@/lib/clipboard';
import { useSettingsWrite } from '../hooks/useSettings';
import { cleanPin, isPin, validateNewPin } from '../lib/pinForm';

type Mode = 'idle' | 'change' | 'disable';
const pinInput = { type: 'password', inputMode: 'numeric', maxLength: 4, autoComplete: 'off', dir: 'ltr', className: 'text-center tracking-[0.5em]' } as const;

/** Turn the 4-digit app lock on, change it, or turn it off. The recovery key is shown once, right after the PIN is saved. */
export function PinCard({ settings }: { settings: SettingsData }) {
  const enabled = settings.pinEnabled;
  const [mode, setMode] = useState<Mode>('idle');
  const [current, setCurrent] = useState('');
  const [pin, setPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState<{ current?: string; pin?: string; confirm?: string }>({});
  const [recoveryKey, setRecoveryKey] = useState<string | null>(null);

  const reset = () => { setMode('idle'); setCurrent(''); setPin(''); setConfirm(''); setErrors({}); };
  const save = useSettingsWrite(() => settingsApi.pinSet(pin, enabled ? current : undefined), (r) => { setRecoveryKey(r.recoveryKey); reset(); toast.success(enabled ? 'تم تغيير الرمز' : 'تم تفعيل قفل البرنامج'); });
  const disable = useSettingsWrite(() => settingsApi.pinDisable(current), () => { reset(); toast.success('تم إلغاء قفل البرنامج'); });

  const submitSet = () => {
    const e = { ...validateNewPin(pin, confirm), ...(enabled && !isPin(current) ? { current: 'اكتب الرمز الحالي' } : {}) };
    setErrors(e);
    if (Object.keys(e).length === 0) save.mutate(undefined);
  };
  const submitDisable = () => { if (!isPin(current)) return setErrors({ current: 'اكتب الرمز الحالي' }); setErrors({}); disable.mutate(undefined); };

  const copyKey = async () => { if (await copyText(recoveryKey ?? '')) toast.success('تم نسخ المفتاح'); else toast.error('تعذّر النسخ، انسخه يدويًا'); };

  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold">قفل البرنامج</h2>
          <p className="text-xs text-muted">{enabled ? 'القفل مفعّل: يُطلب الرمز عند كل تشغيل للبرنامج.' : 'اختياري: رمز من 4 أرقام يُطلب عند فتح البرنامج.'}</p>
        </div>
        {mode === 'idle' && (
          enabled
            ? <div className="flex gap-2"><Button variant="outline" onClick={() => { reset(); setMode('change'); }}>تغيير الرمز</Button><Button variant="outline" onClick={() => { reset(); setMode('disable'); }}>إلغاء القفل</Button></div>
            : <Button onClick={() => { reset(); setMode('change'); }}><ShieldCheck size={16} />تفعيل القفل</Button>
        )}
      </div>

      <div className="grid gap-3 sm:grid-cols-2" aria-label="الفرق بين وضع المدير ووضع الفني">
        <div className={`rounded-xl border p-3 ${enabled ? 'border-primary/30 bg-primary-soft/50' : 'border-border bg-background'}`}>
          <div className="flex items-center gap-2 text-sm font-bold text-primary"><ShieldCheck size={18} />وضع المدير</div>
          <p className="mt-1 text-xs text-muted">يدخل بالرمز السري. صلاحيات كاملة: الدرج، الأرباح، التقارير، الإعدادات والنسخ الاحتياطي، وتفاصيل ربح كل عملية.</p>
        </div>
        <div className={`rounded-xl border p-3 ${enabled ? 'border-warning/40 bg-warning-soft/60' : 'border-border bg-background'}`}>
          <div className="flex items-center gap-2 text-sm font-bold text-warning"><UserRound size={18} />وضع الفني</div>
          <p className="mt-1 text-xs text-muted">يدخل باسمه ورمزه الخاص (تضيفه من «الفنيون» بالأسفل)، أو من زر «دخول كفني» دون رمز إذا لم تضف فنيين. يتعامل مع الصيانة والمخزون والعملاء والموردين بشكل عادي.</p>
          <p className="mt-1.5 flex items-start gap-1.5 text-xs font-semibold text-warning"><EyeOff size={14} className="mt-0.5 shrink-0" />تُخفى عنه البيانات المالية الحساسة: الدرج والأرباح والتقارير والإعدادات.</p>
        </div>
      </div>
      {!enabled && <p className="text-xs text-muted">فعّل القفل لتشغيل الوضعين. وبدونه يعمل البرنامج بصلاحيات المدير لكل من يفتحه.</p>}

      {recoveryKey && (
        <div role="status" className="space-y-2 rounded-lg border border-warning/40 bg-warning-soft p-4">
          <p className="text-sm font-bold">احفظ مفتاح الاسترجاع الآن</p>
          <p className="text-xs">إذا نسيت الرمز، فهذا المفتاح هو الطريقة الوحيدة لإلغاء القفل. لن يظهر مرة أخرى.</p>
          <div className="flex items-center gap-2">
            <code dir="ltr" className="flex-1 rounded-md bg-card px-3 py-2 text-center text-base font-bold tracking-wider select-all">{recoveryKey}</code>
            <Button variant="outline" size="icon" aria-label="نسخ المفتاح" onClick={() => void copyKey()}><Copy size={16} /></Button>
          </div>
          <Button size="sm" onClick={() => setRecoveryKey(null)}>حفظته في مكان آمن</Button>
        </div>
      )}

      {mode === 'change' && (
        <div className={`grid gap-3 ${enabled ? 'grid-cols-3' : 'grid-cols-2'}`}>
          {enabled && <Field label="الرمز الحالي" htmlFor="pin-cur" error={errors.current}><Input id="pin-cur" {...pinInput} value={current} onChange={(e) => setCurrent(cleanPin(e.target.value))} /></Field>}
          <Field label={enabled ? 'الرمز الجديد' : 'الرمز (4 أرقام)'} htmlFor="pin-new" error={errors.pin}><Input id="pin-new" {...pinInput} value={pin} onChange={(e) => setPin(cleanPin(e.target.value))} /></Field>
          <Field label="تأكيد الرمز" htmlFor="pin-conf" error={errors.confirm}><Input id="pin-conf" {...pinInput} value={confirm} onChange={(e) => setConfirm(cleanPin(e.target.value))} /></Field>
          <div className="col-span-full flex gap-2"><Button disabled={save.isPending} onClick={submitSet}>{save.isPending ? 'جارٍ الحفظ…' : 'حفظ الرمز'}</Button><Button variant="ghost" onClick={reset}>إلغاء</Button></div>
        </div>
      )}

      {mode === 'disable' && (
        <div className="grid grid-cols-3 gap-3">
          <Field label="الرمز الحالي" htmlFor="pin-off" error={errors.current}><Input id="pin-off" {...pinInput} value={current} onChange={(e) => setCurrent(cleanPin(e.target.value))} /></Field>
          <div className="col-span-2 flex items-end gap-2"><Button variant="danger" disabled={disable.isPending} onClick={submitDisable}>{disable.isPending ? 'جارٍ الإلغاء…' : 'إلغاء القفل'}</Button><Button variant="ghost" onClick={reset}>رجوع</Button></div>
        </div>
      )}
    </Card>
  );
}
