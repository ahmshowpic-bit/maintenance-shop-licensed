import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ToolListQuery } from '@shared/types/inventory';
import { inventoryApi } from '@/api/inventory';
import { withDrawerFunding } from '@/modules/treasury/lib/drawerFunding';

export const toolsKeys = {
  all: ['tools'] as const,
  list: (q: ToolListQuery) => ['tools', 'list', q] as const,
  stats: ['tools', 'stats'] as const,
};

export const useToolList = (q: ToolListQuery) =>
  useQuery({ queryKey: toolsKeys.list(q), queryFn: () => inventoryApi.tools(q), placeholderData: keepPreviousData });

export const useToolStats = () => useQuery({ queryKey: toolsKeys.stats, queryFn: inventoryApi.toolsStats });

/** Every write refreshes the tools screen, the stock screens (the same items) and the drawer (a cash purchase leaves it). */
export function useToolWrite<V, R>(fn: (v: V) => Promise<R>, onSuccess?: (r: R, v: V) => void) {
  const qc = useQueryClient();
  return useMutation<R, Error, V>({
    mutationFn: withDrawerFunding(fn),
    onSuccess: (r, v) => {
      onSuccess?.(r, v);
      void qc.invalidateQueries({ queryKey: toolsKeys.all });
      void qc.invalidateQueries({ queryKey: ['inventory'] });
      void qc.invalidateQueries({ queryKey: ['treasury'] });
      void qc.invalidateQueries({ queryKey: ['suppliers'] });
    },
  });
}
