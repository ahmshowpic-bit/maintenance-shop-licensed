import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { settingsApi } from '@/api/settings';

export const setKeys = { settings: ['settings'] as const, backups: ['settings', 'backups'] as const };

export const useSettings = () => useQuery({ queryKey: setKeys.settings, queryFn: settingsApi.get, staleTime: 30_000 });
export const useBackups = (enabled = true) => useQuery({ queryKey: setKeys.backups, queryFn: settingsApi.backups, enabled });

/** Writes refresh the settings (the sidebar shows the shop name, the home page the last backup) and the dashboard. */
export function useSettingsWrite<V, R>(fn: (v: V) => Promise<R>, onSuccess?: (r: R, v: V) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r, v) => { onSuccess?.(r, v); void qc.invalidateQueries({ queryKey: setKeys.settings }); void qc.invalidateQueries({ queryKey: ['dashboard'] }); },
  });
}
