import type { SettingsData } from '@shared/types/settings';
import type { TechnicianInfo } from '@shared/types/staff';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { History, UserPlus, UserRound } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { settingsApi } from '@/api/settings';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input, Select } from '@/components/ui/input';
import { formatDateTime } from '@/lib/dates';
import { cleanPin, isPin } from '../lib/pinForm';
import { userErrorText } from '@/lib/userError';
import { LockedFeature } from '@/modules/license/components/FeatureLocked';
import { useFeature } from '@/modules/license/hooks/useLicense';

const staffKey = ['settings', 'staff'] as const;
const pinInput = { type: 'password', inputMode: 'numeric', maxLength: 4, autoComplete: 'off', dir: 'ltr', className: 'w-24 text-center tracking-[0.4em]' } as const;

function Row({ t, onDone }: { t: TechnicianInfo; onDone: () => void }) {
  const [editing, setEditing] = useState(false);
  const [pin, setPin] = useState('');
  const fail = (e: unknown): void => { toast.error(userErrorText(e, 'تعذّر الحفظ')); };
  const save = useMutation({ mutationFn: (b: { pin?: string; active?: boolean }) => settingsApi.staffUpdate(t.id, b), onSuccess: () => { setEditing(false); setPin(''); onDone(); toast.success('تم الحفظ'); }, onError: fail });
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
      <UserRound size={16} className={t.active ? 'text-primary' : 'text-muted'} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-sm font-bold"><span dir="auto" className="truncate">{t.name}</span>{!t.active && <span className="rounded-full bg-background px-2 py-0.5 text-[10px] font-semibold text-muted">موقوف</span>}</div>
        <div className="text-xs text-muted">عمليات اليوم: {t.opsToday}{t.lastActionAt ? ` · آخر نشاط ${formatDateTime(t.lastActionAt)}` : ''}</div>
      </div>
      {editing ? (
        <div className="flex items-center gap-2">
          <Input {...pinInput} aria-label={`الرمز الجديد لـ ${t.name}`} placeholder="••••" value={pin} onChange={(e) => setPin(cleanPin(e.target.value))} autoFocus />
          <Button size="sm" disabled={!isPin(pin) || save.isPending} onClick={() => save.mutate({ pin })}>حفظ</Button>
          <Button size="sm" variant="ghost" onClick={() => { setEditing(false); setPin(''); }}>إلغاء</Button>
        </div>
      ) : (
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => setEditing(true)}>تغيير الرمز</Button>
          <Button size="sm" variant="outline" disabled={save.isPending} onClick={() => save.mutate({ active: !t.active })}>{t.active ? 'إيقاف' : 'تفعيل'}</Button>
        </div>
      )}
    </li>
  );
}

/** Manager only: technicians (each with his own 4-digit PIN) and the who-did-what log. */
export function StaffCard({ settings }: { settings: SettingsData }) {
  const qc = useQueryClient();
  const staffAllowed = useFeature('staff');
  const staff = useQuery({ queryKey: staffKey, queryFn: settingsApi.staff, enabled: staffAllowed === true });
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [showLog, setShowLog] = useState(false);
  const [actor, setActor] = useState('');
  const log = useQuery({ queryKey: [...staffKey, 'activity', actor], queryFn: () => settingsApi.activity(actor || undefined), enabled: showLog });
  const refresh = (): void => { void qc.invalidateQueries({ queryKey: staffKey }); };
  const add = useMutation({
    mutationFn: () => settingsApi.staffCreate({ name: name.trim(), pin }),
    onSuccess: () => { setName(''); setPin(''); refresh(); toast.success('تمت إضافة الفني'); },
    onError: (e) => { toast.error(userErrorText(e, 'تعذّرت الإضافة')); },
  });
  const canAdd = name.trim().length > 0 && isPin(pin) && !add.isPending;
  const people = ['المدير', ...(staff.data ?? []).map((t) => t.name)];

  if (staffAllowed === false) {
    return (
      <LockedFeature feature="staff">
        <Card className="space-y-3 p-4" aria-hidden="true">
          <h2 className="text-lg font-bold">الفنيون وسجل النشاط</h2>
          <div className="h-4 w-2/3 rounded bg-background" />
          <div className="h-9 w-48 rounded-lg bg-background" />
        </Card>
      </LockedFeature>
    );
  }
  return (
    <Card className="space-y-3 p-4">
      <div>
        <h2 className="text-lg font-bold">الفنيون وسجل النشاط</h2>
        <p className="text-xs text-muted">
          {settings.pinEnabled
            ? 'كل فني يختار اسمه ويكتب رمزه الخاص، فيُسجَّل كل تعديل باسمه. الفني لا يرى الدرج ولا الأرباح ولا التقارير ولا الإعدادات.'
            : 'فعّل قفل البرنامج أولاً حتى يختار كل فني اسمه ويكتب رمزه عند الدخول.'}
        </p>
      </div>

      <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (canAdd) add.mutate(); }}>
        <Input className="min-w-40 flex-1" placeholder="اسم الفني" aria-label="اسم الفني" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
        <Input {...pinInput} placeholder="الرمز" aria-label="رمز الفني (4 أرقام)" value={pin} onChange={(e) => setPin(cleanPin(e.target.value))} />
        <Button type="submit" disabled={!canAdd}><UserPlus size={16} />إضافة</Button>
      </form>

      {staff.isError && <p role="alert" className="text-sm text-danger">{userErrorText(staff.error, 'تعذّر تحميل الفنيين.')}</p>}
      {staff.data && staff.data.length === 0 && <p className="rounded-lg bg-background p-3 text-center text-xs text-muted">لا يوجد فنيون بعد.</p>}
      {staff.data && staff.data.length > 0 && <ul className="divide-y divide-border rounded-lg border border-border">{staff.data.map((t) => <Row key={t.id} t={t} onDone={refresh} />)}</ul>}

      <div className="border-t border-border pt-3">
        <Button variant="soft" size="sm" onClick={() => setShowLog((v) => !v)} aria-expanded={showLog}><History size={16} />{showLog ? 'إخفاء سجل النشاط' : 'عرض سجل النشاط'}</Button>
        {showLog && (
          <div className="mt-3 space-y-2">
            <Select aria-label="تصفية السجل حسب الشخص" value={actor} onChange={(e) => setActor(e.target.value)}>
              <option value="">كل الأشخاص</option>
              {people.map((p) => <option key={p} value={p}>{p}</option>)}
            </Select>
            {log.isLoading && <p className="text-xs text-muted">جارٍ التحميل…</p>}
            {log.data && log.data.length === 0 && <p className="rounded-lg bg-background p-3 text-center text-xs text-muted">لا توجد عمليات مسجّلة بعد.</p>}
            {log.data && log.data.length > 0 && (
              <ul className="max-h-[32rem] divide-y divide-border overflow-y-auto rounded-lg border border-border text-sm">
                {log.data.map((r, i) => (
                  <li key={`${r.at}-${i}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2">
                    <span className="min-w-28 font-bold" dir="auto">{r.actorName}</span>
                    <span className="min-w-48">{r.action}</span>
                    <span className="flex-1 text-xs">
                      {r.deviceCode && (
                        <>
                          <span className="font-bold tabular-nums" dir="ltr">{r.deviceCode}</span>
                          {(r.deviceModel || r.customerName) && <span className="ms-2 text-muted" dir="auto">{[r.deviceModel, r.customerName].filter(Boolean).join(' · ')}</span>}
                        </>
                      )}
                    </span>
                    <span className="text-xs text-muted">{formatDateTime(r.at)}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-[11px] text-muted">يُحفظ السجل 6 أشهر، ويشمل التعديلات المحفوظة فقط (لا القراءة ولا المحاولات المرفوضة).</p>
          </div>
        )}
      </div>
    </Card>
  );
}
