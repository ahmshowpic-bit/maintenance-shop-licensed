import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { withDrawerFunding } from '@/modules/treasury/lib/drawerFunding';
import type { ItemListQuery } from '@shared/types/inventory';
import { inventoryApi } from '@/api/inventory';
import { useFeature } from '@/modules/license/hooks/useLicense';

export const invKeys = {
  all: ['inventory'] as const,
  list: (q: ItemListQuery) => ['inventory', 'list', q] as const,
  stats: ['inventory', 'stats'] as const,
  alerts: ['inventory', 'alerts'] as const,
  brands: ['inventory', 'brands'] as const,
  categories: ['inventory', 'categories'] as const,
  movements: (id: number, page: number) => ['inventory', 'movements', id, page] as const,
  models: (q: string) => ['inventory', 'models', q] as const,
};

export const useItemList = (q: ItemListQuery) =>
  useQuery({ queryKey: invKeys.list(q), queryFn: () => inventoryApi.list(q), placeholderData: keepPreviousData });
export const useStockStats = () => useQuery({ queryKey: invKeys.stats, queryFn: inventoryApi.stats });
export const useStockAlerts = () => {
  const allowed = useFeature('shortages');
  return useQuery({ queryKey: invKeys.alerts, queryFn: inventoryApi.alerts, enabled: allowed === true });
};
export const useBrands = () => useQuery({ queryKey: invKeys.brands, queryFn: inventoryApi.brands, staleTime: 60_000 });
export const useCategories = () => useQuery({ queryKey: invKeys.categories, queryFn: inventoryApi.categories });
export const useMovements = (id: number | null, page: number) =>
  useQuery({ queryKey: invKeys.movements(id ?? 0, page), queryFn: () => inventoryApi.movements(id as number, page), enabled: id !== null, placeholderData: keepPreviousData });
export const useModelSuggestions = (q: string) =>
  useQuery({ queryKey: invKeys.models(q), queryFn: () => inventoryApi.models(q), enabled: q.trim().length > 0, placeholderData: keepPreviousData });

/** Every write refreshes the whole inventory cache (lists, stats, alerts, the repairs part picker) and the treasury (purchases move capital). */
export function useInventoryWrite<V, R>(fn: (v: V) => Promise<R>, onSuccess?: (r: R, v: V) => void) {
  const qc = useQueryClient();
  return useMutation<R, Error, V>({
    mutationFn: withDrawerFunding(fn),
    onSuccess: (r, v) => {
      onSuccess?.(r, v);
      void qc.invalidateQueries({ queryKey: invKeys.all });
      void qc.invalidateQueries({ queryKey: ['treasury'] });
    },
  });
}
