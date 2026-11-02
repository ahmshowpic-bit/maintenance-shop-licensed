import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { withDrawerFunding } from '@/modules/treasury/lib/drawerFunding';
import type { SupplierListQuery } from '@shared/types/parties';
import { suppliersApi } from '@/api/suppliers';

export const supKeys = {
  all: ['suppliers'] as const,
  list: (q: SupplierListQuery) => ['suppliers', 'list', q] as const,
  summary: ['suppliers', 'summary'] as const,
  statement: (id: number) => ['suppliers', 'statement', id] as const,
};

export const useSupplierList = (q: SupplierListQuery) => useQuery({ queryKey: supKeys.list(q), queryFn: () => suppliersApi.list(q) });
export const useSupplierSummary = () => useQuery({ queryKey: supKeys.summary, queryFn: suppliersApi.summary });
export const useStatement = (id: number | null) =>
  useQuery({ queryKey: supKeys.statement(id ?? 0), queryFn: () => suppliersApi.statement(id as number), enabled: id !== null });

/** Invoices change the stock; payments and paid invoices move capital — so every write refreshes suppliers, inventory and treasury. */
export function useSupplierWrite<V, R>(fn: (v: V) => Promise<R>, onSuccess?: (r: R, v: V) => void) {
  const qc = useQueryClient();
  return useMutation<R, Error, V>({
    mutationFn: withDrawerFunding(fn),
    onSuccess: (r, v) => {
      onSuccess?.(r, v);
      for (const k of ['suppliers', 'inventory', 'treasury']) void qc.invalidateQueries({ queryKey: [k] });
    },
  });
}
