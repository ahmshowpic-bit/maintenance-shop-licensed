import type { LoginResult } from '@shared/types/staff';
import { ShieldAlert, X } from 'lucide-react';
import { formatDateTime } from '@/lib/dates';

/** Shown to the manager once after login if someone typed a wrong PIN while he was away. */
export function SecurityAlert({ alert, onClose }: { alert: NonNullable<LoginResult['alert']>; onClose: () => void }) {
  return (
    <div role="alert" className="mb-3 flex items-start gap-3 rounded-xl border border-warning/40 bg-warning-soft px-4 py-3 text-sm">
      <ShieldAlert size={20} className="mt-0.5 shrink-0 text-warning" />
      <p className="flex-1 leading-6">
        حاول أحدهم الدخول برمز خاطئ <strong>{alert.count}</strong> {alert.count === 1 ? 'مرة' : 'مرات'} منذ آخر دخول لك (آخرها {formatDateTime(alert.last)}) على: <span dir="auto">{alert.targets.join('، ')}</span>.
      </p>
      <button type="button" aria-label="إخفاء التنبيه" onClick={onClose} className="rounded-md p-1 text-muted hover:bg-white/60 hover:text-foreground"><X size={16} /></button>
    </div>
  );
}
