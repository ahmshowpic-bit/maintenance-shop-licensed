import { useState } from 'react';
import { toast } from 'sonner';
import { settingsApi } from '@/api/settings';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { formatDateTime } from '@/lib/dates';
import { useSettingsWrite, setKeys } from '../hooks/useSettings';
import { useQueryClient } from '@tanstack/react-query';
import { PASSWORD_LENGTH, onlyDigits, validateNewPassword } from '../lib/backupForm';

export type BackupAction = { kind: 'create' } | { kind: 'verify'; name: string } | { kind: 'restore'; name: string };

/** One dialog for the three password-protected actions: create a backup, check one, restore one. */
export function BackupActionDialog({ action, onClose }: { action: BackupAction | null; onClose: () => void }) {
  return action ? <Inner key={action.kind + ('name' in action ? action.name : '')} action={action} onClose={onClose} /> : null;
}

function Inner({ action, onClose }: { action: BackupAction; onClose: () => void }) {
  const qc = useQueryClient();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [understood, setUnderstood] = useState(false);
  const [errors, setErrors] = useState<{ password?: string; confirm?: string }>({});
  const [restarting, setRestarting] = useState(false);

  const refresh = () => { void qc.invalidateQueries({ queryKey: setKeys.backups }); };
  const create = useSettingsWrite((p: string) => settingsApi.createBackup(p), (b) => { toast.success(`تم إنشاء النسخة ${b.name}`); refresh(); onClose(); });
  const verify = useSettingsWrite((p: string) => settingsApi.verify((action as { name: string }).name, p), (r) => { toast.success(`النسخة سليمة وكلمة المرور صحيحة (بتاريخ ${formatDateTime(r.createdAt)})`); onClose(); });
  const restore = useSettingsWrite((p: string) => settingsApi.restore((action as { name: string }).name, p), () => setRestarting(true));
  const pending = create.isPending || verify.isPending || restore.isPending;

  const submit = () => {
    if (action.kind === 'create') {
      const e = validateNewPassword(password, confirm);
      setErrors(e);
      if (!e.password && !e.confirm) create.mutate(password);
    } else if (!password) setErrors({ password: 'كلمة المرور مطلوبة' });
    else if (password.length !== PASSWORD_LENGTH) setErrors({ password: `كلمة المرور يجب أن تكون ${PASSWORD_LENGTH} أرقام فقط` });
    else if (action.kind === 'verify') verify.mutate(password);
    else if (understood) restore.mutate(password);
  };

  if (restarting) {
    return (
      <DialogShell open onOpenChange={() => undefined} size="md" title="جارٍ إعادة تشغيل البرنامج">
        <p className="p-2 text-sm leading-7">تم تجهيز الاسترجاع بنجاح. سيُغلق البرنامج ويُفتح من جديد خلال ثوانٍ، وستجد بيانات النسخة الاحتياطية جاهزة. <strong>لا تُغلق الجهاز الآن.</strong></p>
      </DialogShell>
    );
  }

  const titles = { create: 'نسخة احتياطية جديدة', verify: 'فحص نسخة احتياطية', restore: 'استرجاع نسخة احتياطية' } as const;
  return (
    <DialogShell
      open onOpenChange={(o) => !o && !pending && onClose()} size="md" title={titles[action.kind]}
      description={action.kind === 'create' ? 'تُحفظ البيانات كلها داخل ملف واحد محمي بكلمة مرور تختارها.' : action.name}
      footer={<>
        <Button variant={action.kind === 'restore' ? 'danger' : 'primary'} disabled={pending || (action.kind === 'restore' && !understood)} onClick={submit}>
          {pending ? 'جارٍ التنفيذ…' : action.kind === 'create' ? 'إنشاء النسخة' : action.kind === 'verify' ? 'فحص' : 'استرجاع الآن'}
        </Button>
        <Button variant="outline" disabled={pending} onClick={onClose}>إلغاء</Button>
      </>}
    >
      <div className="space-y-4">
        {action.kind === 'create' && (
          <p className="rounded-lg bg-warning-soft p-3 text-sm leading-7 text-warning">
            <strong>احفظ كلمة المرور في مكان آمن.</strong> لو نسيتها لا يمكن فتح النسخة بأي طريقة، ولا يمكن لأحد استرجاعها لك.
          </p>
        )}
        {action.kind === 'restore' && (
          <div className="space-y-3">
            <p className="rounded-lg bg-danger-soft p-3 text-sm leading-7 text-danger">
              <strong>سيتم استبدال كل بيانات البرنامج الحالية</strong> ببيانات هذه النسخة، ويُعاد تشغيل البرنامج. بياناتك الحالية تُحفظ تلقائياً في مجلد النسخ باسم يبدأ بـ pre-restore فيمكن الرجوع لها.
            </p>
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1 size-4 accent-primary" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />أفهم أن البيانات الحالية ستُستبدل ببيانات النسخة</label>
          </div>
        )}
        <Field label={action.kind === 'create' ? 'كلمة المرور' : 'كلمة مرور النسخة'} htmlFor="bk-pw" required error={errors.password}>
          <Input id="bk-pw" type="password" autoFocus autoComplete="new-password" inputMode="numeric" maxLength={PASSWORD_LENGTH} placeholder="4 أرقام" value={password} onChange={(e) => { const v = onlyDigits(e.target.value); setPassword(v); setErrors({}); if (action.kind === 'create' && v.length === PASSWORD_LENGTH) document.getElementById('bk-pw2')?.focus(); }} onKeyDown={(e) => e.key === 'Enter' && action.kind !== 'create' && submit()} />
        </Field>
        {action.kind === 'create' && (
          <Field label="تأكيد كلمة المرور" htmlFor="bk-pw2" required error={errors.confirm}>
            <Input id="bk-pw2" type="password" inputMode="numeric" maxLength={PASSWORD_LENGTH} placeholder="أعد كتابة الأرقام" autoComplete="new-password" value={confirm} onChange={(e) => { setConfirm(onlyDigits(e.target.value)); setErrors({}); }} onKeyDown={(e) => e.key === 'Enter' && submit()} />
          </Field>
        )}
      </div>
    </DialogShell>
  );
}
