import type { SettingsData } from '@shared/types/settings';
import { Copy, Download, FolderInput, RotateCcw, ShieldCheck, Trash2, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { settingsApi } from '@/api/settings';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { formatDateTime } from '@/lib/dates';
import { useBackups, useSettingsWrite, setKeys } from '../hooks/useSettings';
import { backupIsStale, daysSince, formatBytes } from '../lib/backupForm';
import { useQueryClient } from '@tanstack/react-query';
import { BackupActionDialog, type BackupAction } from './BackupActionDialog';

export function BackupCard({ settings }: { settings: SettingsData }) {
  const qc = useQueryClient();
  const backups = useBackups();
  const [action, setAction] = useState<BackupAction | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const refresh = () => { void qc.invalidateQueries({ queryKey: setKeys.backups }); };
  const remove = useSettingsWrite((name: string) => settingsApi.remove(name), () => { toast.success('تم حذف النسخة'); setConfirmDelete(null); refresh(); });
  const download = useSettingsWrite((name: string) => settingsApi.download(name), () => toast.success('تم تجهيز الملف للحفظ'));
  const importer = useSettingsWrite((f: File) => settingsApi.importFile(f), (b) => { toast.success(`تم استيراد النسخة ${b.name}`); refresh(); });

  const { available, canRestore, dir, lastBackupAt } = settings.backup;
  const days = daysSince(lastBackupAt);
  const stale = backupIsStale(lastBackupAt);

  if (!available) return <Card className="p-5"><h2 className="text-lg font-bold">النسخ الاحتياطي</h2><p className="mt-2 text-sm text-muted">غير متاح في هذا الوضع.</p></Card>;

  return (
    <Card className="space-y-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-bold">النسخ الاحتياطي</h2>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setAction({ kind: 'create' })}><ShieldCheck size={16} />نسخة احتياطية الآن</Button>
          <Button variant="outline" disabled={importer.isPending} onClick={() => fileInput.current?.click()}><Upload size={16} />{importer.isPending ? 'جارٍ الاستيراد…' : 'استيراد نسخة'}</Button>
          <input ref={fileInput} type="file" accept=".msbak" className="hidden" aria-label="اختيار ملف نسخة احتياطية"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) importer.mutate(f); e.target.value = ''; }} />
        </div>
      </div>

      <p className={`rounded-lg p-3 text-sm leading-7 ${stale ? 'bg-warning-soft text-warning' : 'bg-success-soft text-success'}`}>
        {lastBackupAt === null ? 'لم تأخذ نسخة احتياطية بعد. خد واحدة الآن.' : days === 0 ? `آخر نسخة: اليوم (${formatDateTime(lastBackupAt)})` : `آخر نسخة منذ ${days} يوم (${formatDateTime(lastBackupAt)})`}
      </p>

      <div className="rounded-lg bg-background p-3 text-sm leading-7 text-muted">
        <strong className="text-foreground">ليه كلمة مرور؟</strong> قاعدة بياناتك مشفّرة بمفتاح مربوط بحساب ويندوز على هذا الجهاز. لو الجهاز اتعطل أو اتعمل له تثبيت جديد، نسخة من الملف وحدها لا تُفتح. النسخة الاحتياطية هنا تحمل المفتاح معاها محمياً بكلمة المرور، فتقدر تسترجعها على أي جهاز.
        <br /><strong className="text-foreground">انسخ ملف النسخة بعيداً عن الجهاز</strong> (فلاشة أو سحابة) باستخدام زر «تنزيل».
      </div>

      {backups.isPending ? <p className="text-sm text-muted">جارٍ التحميل…</p> : backups.isError ? <p role="alert" className="text-sm text-danger">{backups.error.message}</p>
        : (backups.data ?? []).length === 0 ? <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted">لا توجد نسخ محفوظة</p>
        : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {(backups.data ?? []).map((b) => (
              <li key={b.name} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <div><div className="font-semibold">{formatDateTime(b.createdAt)}</div><div className="ltr text-start text-xs text-muted">{b.name} · {formatBytes(b.size)}</div></div>
                <div className="flex flex-wrap items-center gap-1">
                  <Button size="sm" variant="ghost" onClick={() => setAction({ kind: 'verify', name: b.name })}><ShieldCheck size={15} />فحص</Button>
                  <Button size="sm" variant="ghost" disabled={download.isPending} onClick={() => download.mutate(b.name)}><Download size={15} />تنزيل</Button>
                  {canRestore && <Button size="sm" variant="ghost" onClick={() => setAction({ kind: 'restore', name: b.name })}><RotateCcw size={15} />استرجاع</Button>}
                  {confirmDelete === b.name
                    ? <Button size="sm" variant="danger" disabled={remove.isPending} onClick={() => remove.mutate(b.name)}>تأكيد الحذف</Button>
                    : <Button size="icon" variant="ghost" className="text-danger" aria-label={`حذف النسخة ${b.name}`} onClick={() => setConfirmDelete(b.name)}><Trash2 size={16} /></Button>}
                </div>
              </li>
            ))}
          </ul>
        )}

      {dir && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
          <FolderInput size={14} />مكان النسخ على الجهاز:<code className="ltr rounded bg-background px-2 py-1">{dir}</code>
          <Button size="sm" variant="ghost" onClick={() => { void navigator.clipboard.writeText(dir).then(() => toast.success('تم نسخ المسار')); }}><Copy size={13} />نسخ</Button>
        </div>
      )}
      <BackupActionDialog action={action} onClose={() => setAction(null)} />
    </Card>
  );
}
