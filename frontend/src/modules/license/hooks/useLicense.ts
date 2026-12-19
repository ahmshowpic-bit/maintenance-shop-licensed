import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { gateOpen, type LicenseGateName } from '@shared/types/license';
import { licenseApi } from '@/api/license';

export const licenseKey = ['license'] as const;

/** Re-checked on window focus and every minute (a local call, essentially free): the status changes when the date passes the expiry. */
export const useLicense = () => useQuery({ queryKey: licenseKey, queryFn: licenseApi.status, staleTime: 0, refetchInterval: 60_000, refetchOnWindowFocus: true });

/** True/false once the license is known; undefined while loading (callers must not fire gated queries yet).
 *  Takes an internal gate name; the signed entitlement behind it is GATE_ENTITLEMENT
 *  (maintenance/staff open with repairs, profits with reports). */
export function useFeature(gate: LicenseGateName): boolean | undefined {
  const q = useLicense();
  return q.data ? gateOpen(q.data.features, gate) : undefined;
}

export function useActivate() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: licenseApi.activate, onSuccess: (s) => { qc.setQueryData(licenseKey, s); } });
}
