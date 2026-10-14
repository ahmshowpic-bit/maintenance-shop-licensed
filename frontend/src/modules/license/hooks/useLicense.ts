import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { licenseApi } from '@/api/license';

export const licenseKey = ['license'] as const;

/** Re-checked on window focus and every 10 minutes: the status changes when the date passes the expiry. */
export const useLicense = () => useQuery({ queryKey: licenseKey, queryFn: licenseApi.status, staleTime: 60_000, refetchInterval: 10 * 60_000, refetchOnWindowFocus: true });

export function useActivate() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: licenseApi.activate, onSuccess: (s) => { qc.setQueryData(licenseKey, s); } });
}
