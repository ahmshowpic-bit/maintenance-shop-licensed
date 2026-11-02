import type { RepairStatus } from '@shared/types/enums';
import { Badge } from './ui/badge';
import { cn } from '@/lib/cn';
import { REPAIR_STATUS_LABEL, STATUS_STYLE } from '@/lib/labels';

/** `failed`: delivered without being repaired («تعذّر الإصلاح») — shown red so it is never mistaken for a normal delivery. */
export function StatusBadge({ status, failed = false, className }: { status: RepairStatus; failed?: boolean; className?: string }) {
  if (failed && status === 'delivered') {
    return (
      <Badge className={cn('bg-danger-soft text-danger', className)}>
        <span className="size-1.5 rounded-full bg-danger" />
        تم التسليم · تعذّر الإصلاح
      </Badge>
    );
  }
  const s = STATUS_STYLE[status];
  return (
    <Badge className={cn(s.badge, className)}>
      <span className={cn('size-1.5 rounded-full', s.dot)} />
      {REPAIR_STATUS_LABEL[status]}
    </Badge>
  );
}
