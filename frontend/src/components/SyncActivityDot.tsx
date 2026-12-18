import { useQuery } from '@tanstack/react-query';
import { syncApi } from '@/api/sync';

/** Green blinking dot only while an exchange is actually running (pending changes,
 *  first transfer, or reconciliation). Driven by local status only: no Firebase
 *  traffic of its own, and hidden entirely while idle. */
export function SyncActivityDot({ peer }: { peer: string }) {
  const status = useQuery({ queryKey: ['sync', 'activity'] as const, queryFn: syncApi.status, refetchInterval: 2000 });
  const boot = status.data?.bootstrap;
  const active = (status.data?.pending ?? 0) > 0 || !!boot?.reconciling
    || (!!boot && ['pairing', 'bootstrapping', 'verifying'].includes(boot.state));
  if (!active) return null;
  return <span role="status" aria-label={`جارٍ المزامنة مع ${peer}`} title={`جارٍ المزامنة مع ${peer}`}
    className="inline-block h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-green-500" />;
}
