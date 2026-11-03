import { useQuery } from '@tanstack/react-query';
import type { AppUpdate } from '../lib/updates';

/** The newer published version (desktop app only), or null = up to date / offline / not the desktop app. Asked once, then every 6 hours; shared by everyone who calls it. */
export function useAppUpdate(): AppUpdate | null {
  const q = useQuery<AppUpdate | null>({
    queryKey: ['app-update'],
    queryFn: () => window.shopShell!.checkForUpdate!(),
    enabled: !!window.shopShell?.checkForUpdate,
    retry: false, staleTime: 6 * 3_600_000, refetchInterval: 6 * 3_600_000, refetchOnWindowFocus: false,
  });
  return q.data ?? null;
}
