import type { RepairStatus } from '@shared/types/enums';
import { Badge } from './ui/badge';
import { cn } from '@/lib/cn';
import { REPAIR_STATUS_LABEL, STATUS_STYLE } from '@/lib/labels';

export function StatusBadge({ status, className }: { status: RepairStatus; className?: string }) {
  const s = STATUS_STYLE[status];
  return (
    <Badge className={cn(s.badge, className)}>
      <span className={cn('size-1.5 rounded-full', s.dot)} />
      {REPAIR_STATUS_LABEL[status]}
    </Badge>
  );
}
