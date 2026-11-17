import type { SettingsData } from '@shared/types/settings';
import { useState } from 'react';
import { toast } from 'sonner';
import { settingsApi } from '@/api/settings';
import { Card } from '@/components/ui/card';
import { Select } from '@/components/ui/input';
import { useSettingsWrite } from '../hooks/useSettings';
import { readMascotPref, writeMascotPref } from '../mascot/mascotPref';

const CHOICES: Array<[number, string]> = [[0, 'بدون قفل تلقائي'], [5, 'بعد 5 دقائق بدون استخدام'], [10, 'بعد 10 دقائق'], [15, 'بعد 15 دقيقة'], [30, 'بعد 30 دقيقة'], [60, 'بعد ساعة']];

/** Auto-lock after inactivity, and whether the lock screen shows the ready / late counts (counts only, never money). */
export function LockOptionsCard({ settings }: { settings: SettingsData }) {
  const save = useSettingsWrite((b: { autoLockMinutes?: number; lockTeaser?: boolean }) => settingsApi.update(b), () => { toast.success('تم الحفظ'); });
  const [mascot, setMascot] = useState(readMascotPref);
  const onError = (e: unknown): void => { toast.error(e instanceof Error ? e.message : 'تعذّر الحفظ'); };
  return (
    <Card className="space-y-3 p-4">
      <div>
        <h2 className="text-lg font-bold">خيارات القفل</h2>
        <p className="text-xs text-muted">{settings.pinEnabled ? 'تعمل مع قفل البرنامج المفعّل.' : 'تعمل بعد تفعيل قفل البرنامج.'}</p>
      </div>
      <label className="flex flex-col gap-1.5 text-sm font-semibold">
        القفل التلقائي
        <Select value={settings.autoLockMinutes} onChange={(e) => save.mutate({ autoLockMinutes: Number(e.target.value) }, { onError })}>
          {CHOICES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </Select>
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1 h-4 w-4" checked={settings.lockTeaser} onChange={(e) => save.mutate({ lockTeaser: e.target.checked }, { onError })} />
        <span><strong>إظهار ملخص سريع في شاشة القفل</strong><span className="block text-xs text-muted">عدد الأجهزة الجاهزة والمتأخرة فقط، بدون أي مبالغ.</span></span>
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1 h-4 w-4" checked={mascot} onChange={(e) => { setMascot(e.target.checked); writeMascotPref(e.target.checked); }} />
        <span><strong>الروبوت «فيكس» في شاشة القفل</strong><span className="block text-xs text-muted">شخصية متحركة تعيش يومها في المحل: تنام وتصحى وتصلّح وتحتفل بالأجهزة الجاهزة. الإعداد خاص بهذا الجهاز.</span></span>
      </label>
    </Card>
  );
}
